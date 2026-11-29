/**
 * sync-knowledge.ts
 *
 * Regenerates structured front matter in knowledge-base Markdown files from
 * the authoritative src/data/ TypeScript modules.
 *
 * This script only updates the front matter fields that are derived from
 * structured data (title, authors, year, href, status, record_id).
 * Body text written by hand is not overwritten.
 *
 * Usage:
 *   npm run rag:sync-knowledge
 *
 * This does NOT ingest the files into Supabase. Run rag:ingest after syncing.
 */

import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { publications } from '../src/data/publications.ts';
import { education } from '../src/data/education.ts';
import { experience } from '../src/data/experience.ts';
import { projects } from '../src/data/projects.ts';
import { researchThemes } from '../src/data/research.ts';
import { site } from '../src/data/site.ts';

const KB_DIR = join(process.cwd(), 'knowledge-base');

type SyncRecord = {
  document_key: string;
  expectedFrontMatter: Record<string, string | null | undefined>;
};

function parseFrontMatter(content: string): {
  data: Record<string, string>;
  body: string;
} {
  const match = content.match(/^---\n([\s\S]*?)\n---\n([\s\S]*)$/);
  if (!match) return { data: {}, body: content };

  const data: Record<string, string> = {};
  for (const line of match[1].split('\n')) {
    const colonIdx = line.indexOf(':');
    if (colonIdx === -1) continue;
    const key = line.slice(0, colonIdx).trim();
    const value = line.slice(colonIdx + 1).trim();
    if (key && value) data[key] = value;
  }

  return { data, body: match[2] };
}

function serializeFrontMatter(data: Record<string, string>): string {
  const lines = Object.entries(data)
    .filter(([, v]) => v !== undefined && v !== null)
    .map(([k, v]) => `${k}: ${v}`);
  return `---\n${lines.join('\n')}\n---\n`;
}

function checkAndUpdate(
  document_key: string,
  expectedFields: Record<string, string | null | undefined>,
  dryRun: boolean
): boolean {
  const filePath = join(KB_DIR, document_key);
  if (!existsSync(filePath)) {
    console.warn(`  [MISSING] ${document_key} — file not found, skipping`);
    return false;
  }

  const content = readFileSync(filePath, 'utf8');
  const { data, body } = parseFrontMatter(content);

  let changed = false;
  for (const [key, expected] of Object.entries(expectedFields)) {
    if (expected == null) continue;
    if (data[key] !== expected) {
      console.log(`  [UPDATE] ${document_key}: ${key}: ${data[key] ?? '(missing)'} → ${expected}`);
      data[key] = expected;
      changed = true;
    }
  }

  if (changed && !dryRun) {
    writeFileSync(filePath, serializeFrontMatter(data) + body, 'utf8');
    console.log(`  [WRITTEN] ${document_key}`);
  }

  return changed;
}

function main() {
  const dryRun = process.argv.includes('--dry-run');
  if (dryRun) {
    console.log('Dry run mode — no files will be written.\n');
  }

  let totalChecked = 0;
  let totalChanged = 0;

  const records: SyncRecord[] = [
    // Profile
    {
      document_key: 'profile.md',
      expectedFrontMatter: {
        title: 'Zaid Rehman — Profile',
        category: 'profile',
        canonical_source: 'src/data/site.ts',
        record_id: 'profile',
        evidence_class: 'published',
      },
    },

    // Education
    {
      document_key: 'education.md',
      expectedFrontMatter: {
        title: 'Education — BRAC University',
        category: 'education',
        canonical_source: 'src/data/education.ts',
        record_id: 'education-bracu',
        evidence_class: 'published',
        href: education.schoolHref ?? undefined,
      },
    },

    // Publications
    ...publications.map((pub) => ({
      document_key: `publications/${pub.id}.md`,
      expectedFrontMatter: {
        title: pub.title.slice(0, 80) + (pub.title.length > 80 ? '...' : ''),
        category: 'publication',
        canonical_source: 'src/data/publications.ts',
        record_id: pub.id,
        evidence_class:
          pub.status === 'published' || pub.status === 'accepted'
            ? 'published'
            : 'under-review',
        href: pub.href ?? undefined,
      },
    })),

    // Experience
    ...experience.map((exp) => {
      const id = exp.organization
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, '');
      return {
        document_key: `experience/${id}.md`,
        expectedFrontMatter: {
          category: 'experience',
          canonical_source: 'src/data/experience.ts',
          evidence_class: 'published',
          href: exp.organizationHref ?? undefined,
        },
      };
    }),

    // Projects
    ...projects.map((proj) => {
      const id = proj.title
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, '')
        .slice(0, 40);
      const href = proj.links[0]?.href;
      return {
        document_key: `projects/${id}.md`,
        expectedFrontMatter: {
          category: 'project',
          canonical_source: 'src/data/projects.ts',
          href: href ?? undefined,
        },
      };
    }),

    // Research themes
    ...researchThemes.map((theme) => {
      const id = theme.title
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, '');
      return {
        document_key: `research/${id}.md`,
        expectedFrontMatter: {
          category: 'research',
          canonical_source: 'src/data/research.ts',
          evidence_class: 'interest',
        },
      };
    }),
  ];

  for (const record of records) {
    totalChecked++;
    const changed = checkAndUpdate(
      record.document_key,
      record.expectedFrontMatter,
      dryRun
    );
    if (changed) totalChanged++;
  }

  console.log(`\nChecked ${totalChecked} files, ${totalChanged} had changes.`);
  if (dryRun && totalChanged > 0) {
    console.log('Re-run without --dry-run to apply changes.');
  }
}

main();
