/**
 * Public contact directory for the portfolio assistant.
 *
 * Values are read from the website source (site.ts) and from whether the CV
 * file is actually present. This module does not copy those URLs and it does
 * not invent missing ones. A channel is either public and verified, withheld
 * (never disclose), or unknown (not in the verified sources — absence here is
 * not a claim that Zaid has no such account).
 */

import { cvAvailable } from '../lib/cv.ts';
import { isSafeHttpUrl, isSafeMailtoUrl } from '../lib/rag/safe-url.ts';
import { profiles, selfName, site } from './site.ts';

export type ChannelAvailability = 'public' | 'withheld' | 'unknown';

export type ChannelId =
  | 'name'
  | 'email'
  | 'website'
  | 'linkedin'
  | 'github'
  | 'google_scholar'
  | 'orcid'
  | 'researchgate'
  | 'cv'
  | 'publications'
  | 'contact_page'
  | 'phone'
  | 'whatsapp'
  | 'telegram'
  | 'booking'
  | 'contact_form'
  | 'residential_address'
  | 'office_address'
  | 'academic_documents'
  | 'recommendations';

export interface PublicChannel {
  id: ChannelId;
  label: string;
  description?: string;
  availability: ChannelAvailability;
  verified: boolean;
  /** The assistant may quote value / href. */
  disclose: boolean;
  value: string | null;
  href: string | null;
}

export interface ContactCatalog {
  name: string;
  channels: readonly PublicChannel[];
}

function hidden(
  id: ChannelId,
  label: string,
  availability: 'withheld' | 'unknown',
  description: string,
): PublicChannel {
  return {
    id,
    label,
    description,
    availability,
    verified: false,
    disclose: false,
    value: null,
    href: null,
  };
}

function publicLink(id: ChannelId, label: string, href: string | null, description?: string): PublicChannel {
  if (!href || !isSafeHttpUrl(href)) return hidden(id, label, 'unknown', 'No verified public URL is configured.');
  return {
    id,
    label,
    description,
    availability: 'public',
    verified: true,
    disclose: true,
    value: href,
    href,
  };
}

function profileLink(id: ChannelId, label: string): PublicChannel {
  const href = profiles.find((profile) => profile.label === label)?.href ?? null;
  return publicLink(id, label, href);
}

function siteAnchor(id: ChannelId, label: string, hash: string): PublicChannel {
  try {
    const url = new URL(site.url);
    url.hash = hash;
    return publicLink(id, label, url.href);
  } catch {
    return hidden(id, label, 'unknown', 'The portfolio URL is not a valid absolute URL.');
  }
}

function emailChannel(): PublicChannel {
  const value = site.email.trim();
  const href = `mailto:${value}`;
  if (!isSafeMailtoUrl(href)) {
    return hidden('email', 'Email', 'unknown', 'The configured email did not pass validation.');
  }
  return {
    id: 'email',
    label: 'Email',
    description: site.contactNote,
    availability: 'public',
    verified: true,
    disclose: true,
    value,
    href,
  };
}

function websiteChannel(): PublicChannel {
  const channel = publicLink('website', 'Website', site.url, 'Personal website and portfolio.');
  return channel;
}

function cvChannel(): PublicChannel {
  if (!cvAvailable) {
    return hidden(
      'cv',
      'CV',
      'unknown',
      'A CV filename is configured, but the PDF is not in this copy of the site.',
    );
  }
  try {
    const href = new URL(site.cvPath, site.url).href;
    const channel = publicLink('cv', 'CV', href);
    if (!channel.disclose) return channel;
    return { ...channel, value: site.cvFilename };
  } catch {
    return hidden('cv', 'CV', 'unknown', 'The configured CV path is not a valid URL.');
  }
}

function nameChannel(): PublicChannel {
  const value = selfName.trim();
  if (!value) return hidden('name', 'Name', 'unknown', 'No public name is configured.');
  return {
    id: 'name',
    label: 'Name',
    availability: 'public',
    verified: true,
    disclose: true,
    value,
    href: null,
  };
}

/**
 * The assistant's contact directory. Rebuilds from site.ts on each call so a
 * test can clone and edit a snapshot without changing the live site data.
 */
export function liveContactCatalog(): ContactCatalog {
  return {
    name: selfName,
    channels: [
      nameChannel(),
      emailChannel(),
      websiteChannel(),
      profileLink('linkedin', 'LinkedIn'),
      profileLink('github', 'GitHub'),
      profileLink('google_scholar', 'Google Scholar'),
      profileLink('orcid', 'ORCID'),
      hidden('researchgate', 'ResearchGate', 'unknown', 'No ResearchGate URL is listed in the portfolio profiles.'),
      cvChannel(),
      siteAnchor('publications', 'Publications', 'publications'),
      siteAnchor('contact_page', 'Contact', 'contact'),
      hidden('phone', 'Phone', 'unknown', 'No phone number is marked for public disclosure.'),
      hidden('whatsapp', 'WhatsApp', 'unknown', 'No WhatsApp number or link is listed.'),
      hidden('telegram', 'Telegram', 'unknown', 'No Telegram handle or link is listed.'),
      hidden('booking', 'Booking', 'unknown', 'No public booking link is listed.'),
      hidden('contact_form', 'Contact form', 'unknown', 'The portfolio has a contact section, not a separate form.'),
      hidden(
        'residential_address',
        'Home address',
        'withheld',
        'Residential location is never disclosed through the assistant.',
      ),
      hidden('office_address', 'Office address', 'unknown', 'No office address is approved for public disclosure.'),
      hidden(
        'academic_documents',
        'Academic documents',
        'unknown',
        'Transcripts and certificates are not published on the portfolio.',
      ),
      hidden(
        'recommendations',
        'Recommendations',
        'withheld',
        'Recommendation letters and referee details are private.',
      ),
    ],
  };
}

export function channelById(catalog: ContactCatalog, id: ChannelId): PublicChannel | undefined {
  return catalog.channels.find((channel) => channel.id === id);
}

export function isDisclosedLink(channel: PublicChannel | undefined): channel is PublicChannel & { href: string; value: string } {
  if (!channel || !channel.disclose || channel.availability !== 'public' || !channel.verified) return false;
  if (!channel.href || !channel.value) return false;
  return isSafeHttpUrl(channel.href) || isSafeMailtoUrl(channel.href);
}
