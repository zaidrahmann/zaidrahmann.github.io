/**
 * Turns internal grounding records into public links.
 *
 * The chunk title and heading stay on the server. A visitor link is emitted
 * only when the cited document key is attached to a verified HTTPS resource.
 */

import { resourcesForDocumentKey } from '../../data/public-resources.ts';
import { isVisitorResourceUrl } from './safe-url.ts';
import type { VisitorResource } from './types.ts';

export const NO_PUBLIC_RESOURCE = 'No public resource is currently available for this.';

export function resolveVisitorResources(
  cited: ReadonlyArray<{ document_key: string }>,
): VisitorResource[] {
  const seen = new Set<string>();
  const resources: VisitorResource[] = [];

  for (const item of cited) {
    if (!item.document_key || item.document_key.includes('..')) continue;
    for (const resource of resourcesForDocumentKey(item.document_key)) {
      if (!resource.verified || resource.visibility !== 'public') continue;
      if (!isVisitorResourceUrl(resource.url)) continue;
      if (seen.has(resource.url)) continue;
      seen.add(resource.url);
      resources.push({
        title: resource.title,
        href: resource.url,
        type: resource.type,
        description: resource.description,
      });
    }
  }

  return resources;
}
