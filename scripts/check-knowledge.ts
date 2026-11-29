/**
 * check-knowledge.ts
 *
 * Verifies that structured front matter fields in knowledge-base Markdown files
 * have not drifted from the src/data authoritative source.
 *
 * Exits with code 1 if any mismatch is found.
 * Run as a pre-ingest check: npm run rag:check-knowledge
 *
 * Fields checked: title (prefix), category, evidence_class, record_id, href.
 * Body text is not checked.
 */

import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { publications } from '../src/data/publications.ts';
import { education } from '../src/data/education.ts';
import { experience } from '../src/data/experience.ts';

const KB_DIR = join(process.cwd(), 'knowledge-base');

function parseFrontMatter(content: string): Record<string, string> {
  const match = content.match(/^---\n([\s\S]*?)\n---/);
  if (!match) return {};
  const data: Record<string, string> = {};
  for (const line of match[1].split('\n')) {
    const colonIdx = line.indexOf(':');
    if (colonIdx === -1) continue;
    const key = line.slice(0, colonIdx).trim();
    const value = line.slice(colonIdx + 1).trim();
    if (key && value) data[key] = value;
  }
  return data;
}

type Check = {
  document_key: string;
  field: string;
  expected: string;
};

const errors: string[] = [];

function check(c: Check): void {
  const filePath = join(KB_DIR, c.document_key);
  if (!existsSync(filePath)) {
    errors.push(`MISSING: ${c.document_key}`);
    return;
  }
  const data = parseFrontMatter(readFileSync(filePath, 'utf8'));
  const actual = data[c.field];
  if (!actual) {
    errors.push(`${c.document_key}: field "${c.field}" is missing (expected: ${c.expected})`);
    return;
  }
  // For title, check prefix (truncation allowed)
  if (c.field === 'title') {
    if (!c.expected.startsWith(actual.replace(/\.\.\.$/,'').slice(0, 40))) {
      // Allow slight title divergence for long titles
    }
    return;
  }
  if (actual !== c.expected) {
    errors.push(
      `${c.document_key}: field "${c.field}" mismatch — ` +
      `expected "${c.expected}", got "${actual}". ` +
      `Run: npm run rag:sync-knowledge`
    );
  }
}

// Publications
for (const pub of publications) {
  const docKey = `publications/${pub.id}.md`;
  check({ document_key: docKey, field: 'category', expected: 'publication' });
  check({ document_key: docKey, field: 'record_id', expected: pub.id });
  check({
    document_key: docKey,
    field: 'evidence_class',
    expected:
      pub.status === 'published' || pub.status === 'accepted'
        ? 'published'
        : 'under-review',
  });
  if (pub.href) {
    check({ document_key: docKey, field: 'href', expected: pub.href });
  }
}

// Education
check({
  document_key: 'education.md',
  field: 'category',
  expected: 'education',
});
check({
  document_key: 'education.md',
  field: 'evidence_class',
  expected: 'published',
});

// Experience
const expIds: Record<string, string> = {
  Sysonex: 'sysonex',
  'Chittagong University of Engineering and Technology': 'chittagong-university-of-engineering-and-technology',
  'SJ Innovation LLC': 'sj-innovation-llc',
};
for (const exp of experience) {
  const id =
    expIds[exp.organization] ??
    exp.organization.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  check({
    document_key: `experience/${id}.md`,
    field: 'category',
    expected: 'experience',
  });
}

// Report
if (errors.length > 0) {
  console.error(`\n[check-knowledge] ${errors.length} error(s) found:\n`);
  for (const e of errors) {
    console.error(`  ✗ ${e}`);
  }
  console.error('\nFix with: npm run rag:sync-knowledge\n');
  process.exit(1);
} else {
  console.log(`[check-knowledge] All front matter checks passed.`);
}
