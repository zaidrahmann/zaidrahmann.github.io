/**
 * Verified public resources a visitor can open.
 *
 * Built only from URLs already published in src/data. A knowledge-base file
 * is linked to a resource when that same URL is the file's public counterpart.
 * There is no thesis PDF, demo, or dataset URL in the portfolio data, so none
 * is created here.
 */

import { education } from './education.ts';
import { experience } from './experience.ts';
import { projects } from './projects.ts';
import { publications, type Publication } from './publications.ts';
import { isVisitorResourceUrl } from '../lib/rag/safe-url.ts';
import type { PublicResourceType } from '../lib/rag/types.ts';

export interface PublicResource {
  id: string;
  title: string;
  url: string;
  type: PublicResourceType;
  description: string;
  /** Publication id, project title, or organization name. Not a file path. */
  relatedTo: string;
  visibility: 'public';
  verified: true;
}

const resources = new Map<string, PublicResource>();
const byDocumentKey = new Map<string, string[]>();

function publisher(venue: string): string | null {
  if (/elsevier/i.test(venue)) return 'Elsevier';
  if (/ieee/i.test(venue)) return 'IEEE';
  if (/bulletin of electrical/i.test(venue)) return 'Bulletin of Electrical Engineering and Informatics';
  return null;
}

const SHORT_PAPER: Record<string, string> = {
  'spark-nids': 'SparkML intrusion-detection',
  'burn-depth': 'burn-depth review',
  'feature-envy': 'feature-envy',
  'cse-questions': 'examination-question',
};

function paperLabel(paper: Publication): string {
  const head = paper.title.split(':')[0]?.trim() ?? paper.title;
  const name = SHORT_PAPER[paper.id] ?? (head.length <= 40 ? head : head.slice(0, 40).trim());
  const house = publisher(paper.venue);
  return house ? `Read the ${name} paper (${house})` : `Read the ${name} paper`;
}

function remember(resource: PublicResource, documentKey: string): void {
  const existing = [...resources.values()].find((item) => item.url === resource.url);
  const id = existing?.id ?? resource.id;
  if (!existing) resources.set(resource.id, resource);
  const keys = byDocumentKey.get(documentKey) ?? [];
  if (!keys.includes(id)) keys.push(id);
  byDocumentKey.set(documentKey, keys);
}

function addHttps(
  resource: Omit<PublicResource, 'visibility' | 'verified'>,
  documentKey: string,
): void {
  if (!isVisitorResourceUrl(resource.url)) return;
  if (!resource.title.trim() || isVisitorResourceUrl(resource.title)) return;
  remember({ ...resource, visibility: 'public', verified: true }, documentKey);
}

for (const paper of publications) {
  if (!paper.href || paper.status === 'under-review') continue;
  addHttps(
    {
      id: `publication:${paper.id}`,
      title: paperLabel(paper),
      url: paper.href,
      type: /doi\.org/i.test(paper.href) ? 'doi' : 'publication',
      description: paper.summary,
      relatedTo: paper.id,
    },
    `publications/${paper.id}.md`,
  );
}

const PROJECT_KEYS: Record<string, string> = {
  'CAM-PoEm': 'projects/cam-poem-project.md',
  'Federated detection of feature envy': 'projects/federated-feature-envy.md',
  'DocuMind-RAG': 'projects/documind-rag.md',
  FitHoba: 'projects/fithoba.md',
};

for (const project of projects) {
  const documentKey = PROJECT_KEYS[project.title];
  if (!documentKey) continue;
  for (const link of project.links) {
    const known = [...resources.values()].find((item) => item.url === link.href);
    if (known) {
      remember(known, documentKey);
      continue;
    }
    const github = /github\.com\//i.test(link.href);
    addHttps(
      {
        id: `project:${documentKey}:${link.href}`,
        title: github ? `${project.title} on GitHub` : project.title,
        url: link.href,
        type: github ? 'github' : 'external_reference',
        description: project.summary,
        relatedTo: project.title,
      },
      documentKey,
    );
  }
}

const EXPERIENCE_KEYS: Record<string, string> = {
  Sysonex: 'experience/sysonex.md',
  'Chittagong University of Engineering and Technology': 'experience/cuet.md',
  'SJ Innovation LLC': 'experience/sj-innovation.md',
};

for (const role of experience) {
  const documentKey = EXPERIENCE_KEYS[role.organization];
  if (!documentKey || !role.organizationHref) continue;
  addHttps(
    {
      id: `experience:${documentKey}`,
      title: role.organization,
      url: role.organizationHref,
      type: 'institutional_profile',
      description: `${role.role} at ${role.organization}.`,
      relatedTo: role.organization,
    },
    documentKey,
  );
  for (const part of role.summary) {
    if (!part.href || part.href === role.organizationHref) continue;
    addHttps(
      {
        id: `experience:${documentKey}:${part.href}`,
        title: part.text,
        url: part.href,
        type: part.person ? 'institutional_profile' : 'external_reference',
        description: `${part.text}, linked from the ${role.role} role at ${role.organization}.`,
        relatedTo: role.organization,
      },
      documentKey,
    );
  }
}

if (education.schoolHref) {
  addHttps(
    {
      id: 'education:bracu',
      title: education.school,
      url: education.schoolHref,
      type: 'institutional_profile',
      description: `${education.credential} at ${education.school}.`,
      relatedTo: education.school,
    },
    'education.md',
  );
}

export function publicResourceCatalog(): readonly PublicResource[] {
  return [...resources.values()];
}

export function resourcesForDocumentKey(documentKey: string): readonly PublicResource[] {
  const ids = byDocumentKey.get(documentKey) ?? [];
  return ids
    .map((id) => resources.get(id))
    .filter((item): item is PublicResource => item != null && item.verified && item.visibility === 'public');
}
