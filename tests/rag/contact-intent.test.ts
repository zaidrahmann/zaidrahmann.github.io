/**
 * Public profile and contact answers.
 * Direct questions come from the site directory. A model draft cannot replace them.
 */

import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';

import { parseMarkdown, type BlockNode, type InlineNode } from '../../src/components/chatbot/render.ts';
import { profiles, site } from '../../src/data/site.ts';
import { publications } from '../../src/data/publications.ts';
import {
  channelById,
  liveContactCatalog,
  type ChannelId,
  type ContactCatalog,
} from '../../src/data/public-contact.ts';
import {
  analyzeContact,
  applyAuthoritativeContact,
  contactFactsForPrompt,
  isDeterministicContactQuestion,
  renderDeterministicContact,
} from '../../src/lib/rag/contact-intent.ts';
import { shouldShowSources } from '../../src/lib/rag/citation-policy.ts';
import { isSafeChatUrl } from '../../src/lib/rag/safe-url.ts';
import { composeVisitorChat, shouldBypassRetrieval } from '../../src/lib/rag/visitor-response.ts';
import type { ModelAnswer, RetrievedChunk, RetrievalResult } from '../../src/lib/rag/types.ts';

const NOW = new Date('2026-11-30T06:00:00.000Z');
const EMAIL = site.email;
const MAILTO = `mailto:${EMAIL}`;

const PROFILE_URL = {
  linkedin: profiles.find((profile) => profile.label === 'LinkedIn')?.href ?? '',
  github: profiles.find((profile) => profile.label === 'GitHub')?.href ?? '',
  scholar: profiles.find((profile) => profile.label === 'Google Scholar')?.href ?? '',
  orcid: profiles.find((profile) => profile.label === 'ORCID')?.href ?? '',
};

function hrefsOf(markdown: string): string[] {
  const hrefs: string[] = [];
  const walk = (nodes: InlineNode[]) => {
    for (const node of nodes) {
      if (node.type === 'link') hrefs.push(node.href);
      if (node.type === 'strong' || node.type === 'em') walk(node.children);
    }
  };
  const visit = (blocks: BlockNode[]) => {
    for (const block of blocks) {
      if (block.type === 'p' || block.type === 'heading') walk(block.children);
      if (block.type === 'ul' || block.type === 'ol') for (const item of block.items) walk(item);
    }
  };
  visit(parseMarkdown(markdown));
  return hrefs;
}

function answer(question: string, catalog?: ContactCatalog): string {
  const reply = catalog ? renderDeterministicContact(question, catalog) : renderDeterministicContact(question);
  assert.ok(reply, `expected a direct answer for: ${question}`);
  return reply.answer;
}

function hide(catalog: ContactCatalog, id: ChannelId): ContactCatalog {
  return {
    name: catalog.name,
    channels: catalog.channels.map((channel) =>
      channel.id === id
        ? { ...channel, availability: 'unknown' as const, verified: false, disclose: false, value: null, href: null, description: channel.description }
        : channel,
    ),
  };
}

function chunk(partial: Partial<RetrievedChunk> & { id: string }): RetrievedChunk {
  return {
    document_key: partial.document_key ?? 'projects/cloud-xr.md',
    title: partial.title ?? 'Cloud XR',
    category: partial.category ?? 'project',
    source_kind: partial.source_kind ?? 'markdown',
    heading: partial.heading ?? null,
    page_start: partial.page_start ?? null,
    page_end: partial.page_end ?? null,
    content: partial.content ?? 'A cloud rendering project.',
    metadata: partial.metadata ?? {},
    similarity: partial.similarity ?? 0.9,
    chunk_index: partial.chunk_index ?? 0,
    ...partial,
  };
}

function found(chunks: RetrievedChunk[]): RetrievalResult {
  return { chunks, abstained: false, reason: null };
}

function drafted(text: string, ids: string[], show: boolean | null = false): ModelAnswer {
  return { answer: text, source_ids: ids, insufficient_context: false, show_sources: show };
}

describe('public contact directory', () => {
  const catalog = liveContactCatalog();

  it('reads verified profiles from the site data instead of copying them', () => {
    assert.equal(channelById(catalog, 'email')?.value, EMAIL);
    assert.equal(channelById(catalog, 'email')?.href, MAILTO);
    assert.equal(channelById(catalog, 'website')?.href, site.url);
    assert.equal(channelById(catalog, 'linkedin')?.href, PROFILE_URL.linkedin);
    assert.equal(channelById(catalog, 'github')?.href, PROFILE_URL.github);
    assert.equal(channelById(catalog, 'google_scholar')?.href, PROFILE_URL.scholar);
    assert.equal(channelById(catalog, 'orcid')?.href, PROFILE_URL.orcid);
    assert.equal(channelById(catalog, 'name')?.value, 'Zaid Rehman');
    for (const entry of catalog.channels) {
      if (!entry.href) continue;
      assert.equal(isSafeChatUrl(entry.href), true);
      assert.equal(/example\.com|placeholder|TODO|verified URL/i.test(entry.href), false);
    }
  });

  it('keeps missing and private channels distinct and undisclosed', () => {
    assert.equal(channelById(catalog, 'researchgate')?.availability, 'unknown');
    assert.equal(channelById(catalog, 'phone')?.availability, 'unknown');
    assert.equal(channelById(catalog, 'whatsapp')?.value, null);
    assert.equal(channelById(catalog, 'telegram')?.value, null);
    assert.equal(channelById(catalog, 'booking')?.disclose, false);
    assert.equal(channelById(catalog, 'residential_address')?.availability, 'withheld');
    assert.equal(channelById(catalog, 'residential_address')?.value, null);
    assert.equal(channelById(catalog, 'office_address')?.availability, 'unknown');
    assert.equal(channelById(catalog, 'academic_documents')?.disclose, false);
    assert.equal(channelById(catalog, 'recommendations')?.availability, 'withheld');
    const cv = channelById(catalog, 'cv');
    assert.equal(cv?.disclose, true);
    assert.equal(cv?.href, 'https://zaidrehman.vercel.app/documents/Zaid_Rehman_CV.pdf');
  });
});

describe('direct profile lookups', () => {
  const cases: { question: string; href: string }[] = [
    { question: 'What is his LinkedIn?', href: PROFILE_URL.linkedin },
    { question: 'Give me his LinkedIn profile.', href: PROFILE_URL.linkedin },
    { question: 'Where can I find him on GitHub?', href: PROFILE_URL.github },
    { question: 'What is his Google Scholar?', href: PROFILE_URL.scholar },
    { question: 'Does he have an ORCID?', href: PROFILE_URL.orcid },
    { question: 'What is his personal website?', href: site.url },
    { question: 'Where can I see his portfolio?', href: site.url },
  ];

  for (const sample of cases) {
    it(`returns the verified link for “${sample.question}”`, () => {
      const text = answer(sample.question);
      assert.ok(hrefsOf(text).includes(sample.href));
      assert.equal(analyzeContact(sample.question).deterministic, true);
      assert.doesNotMatch(text, /profile\.md|knowledge-base|Sources/);
    });
  }

  it('says when a profile was never verified', () => {
    const text = answer('Give me his ResearchGate profile.');
    assert.match(text, /don't currently have a verified ResearchGate/i);
    assert.equal(hrefsOf(text).includes(MAILTO), true);
    assert.equal(/researchgate\.net/i.test(text), false);
  });

  it('adds a short explanation only when one is asked for', () => {
    const text = answer('Give me his Google Scholar link and explain what Google Scholar is.');
    assert.ok(hrefsOf(text).includes(PROFILE_URL.scholar));
    assert.match(text, /public index of scholarly publications/i);
    assert.equal(shouldBypassRetrieval('Give me his Google Scholar link and explain what Google Scholar is.'), true);
  });
});

describe('short directory aliases', () => {
  const EMAIL_REPLY = `You can reach him at his professional email: [${EMAIL}](${MAILTO}).`;
  const LINKEDIN_REPLY = `You can connect with him on [LinkedIn](${PROFILE_URL.linkedin}).`;

  const aliases: { question: string; channel: string; href?: string }[] = [
    { question: 'email', channel: 'email', href: MAILTO },
    { question: 'e-mail', channel: 'email', href: MAILTO },
    { question: 'mail', channel: 'email', href: MAILTO },
    { question: 'linkedin', channel: 'linkedin', href: PROFILE_URL.linkedin },
    { question: 'linked in', channel: 'linkedin', href: PROFILE_URL.linkedin },
    { question: 'github', channel: 'github', href: PROFILE_URL.github },
    { question: 'scholar', channel: 'google_scholar', href: PROFILE_URL.scholar },
    { question: 'google scholar', channel: 'google_scholar', href: PROFILE_URL.scholar },
    { question: 'orcid', channel: 'orcid', href: PROFILE_URL.orcid },
    { question: 'researchgate', channel: 'researchgate' },
    { question: 'website', channel: 'website', href: site.url },
    { question: 'portfolio', channel: 'website', href: site.url },
    { question: 'cv', channel: 'cv' },
    { question: 'resume', channel: 'cv' },
  ];

  for (const sample of aliases) {
    it(`treats “${sample.question}” as a deterministic ${sample.channel} lookup`, () => {
      const analysis = analyzeContact(sample.question);
      assert.equal(analysis.deterministic, true, sample.question);
      assert.equal(analysis.channels[0], sample.channel, sample.question);
      assert.equal(shouldBypassRetrieval(sample.question), true, sample.question);
      const text = answer(sample.question);
      if (sample.href) assert.ok(hrefsOf(text).includes(sample.href), sample.question);
      if (sample.channel === 'researchgate') {
        assert.match(text, /don't currently have a verified ResearchGate/i);
        assert.equal(/researchgate\.net/i.test(text), false);
      }
    });
  }

  it('uses the canonical email wording for short and conversational requests', () => {
    for (const question of ['email', 'his email', 'give me his email', 'EMAIL', 'e-mail']) {
      assert.equal(answer(question), EMAIL_REPLY, question);
      assert.deepEqual(hrefsOf(answer(question)), [MAILTO]);
    }
  });

  it('uses the canonical LinkedIn wording for short and conversational requests', () => {
    for (const question of ['linkedin', 'his linkedin', 'can you give me his linkedin', 'LinkedIn?', ' linkedin ']) {
      assert.equal(answer(question), LINKEDIN_REPLY, question);
      assert.deepEqual(hrefsOf(answer(question)), [PROFILE_URL.linkedin]);
    }
  });

  it('normalizes punctuation, case, and spacing', () => {
    for (const question of ['LinkedIn?', 'EMAIL', ' linkedin ', 'Google   Scholar', 'His GitHub.']) {
      assert.equal(analyzeContact(question).deterministic, true, question);
      assert.equal(shouldBypassRetrieval(question), true, question);
    }
  });

  it('does not treat explanatory questions as directory lookups', () => {
    for (const question of [
      'Explain email authentication.',
      'How does LinkedIn work?',
      'Explain GitHub repositories.',
      'What is Google Scholar?',
      'Compare LinkedIn and ResearchGate.',
      'How does he use GitHub in his research?',
      'What is LinkedIn used for?',
      'Explain how to create a LinkedIn profile.',
    ]) {
      assert.equal(analyzeContact(question).deterministic, false, question);
      assert.equal(shouldBypassRetrieval(question), false, question);
    }
  });

  it('routes short phone lookups to the existing refusal', () => {
    for (const question of ['phone', 'mobile', 'number', 'numbers']) {
      assert.equal(analyzeContact(question).deterministic, true, question);
      assert.equal(analyzeContact(question).intents.includes('phone_request'), true, question);
      assert.equal(shouldBypassRetrieval(question), true, question);
      const text = answer(question);
      assert.match(text, /not currently available through this assistant/);
      assert.doesNotMatch(text, /\+\d{6,}/);
    }
  });

  it('keeps mixed research questions on the RAG path', () => {
    for (const question of [
      'Give me his email and explain his thesis.',
      'LinkedIn and research methodology.',
      'Give me his Google Scholar and describe his publications.',
    ]) {
      assert.equal(analyzeContact(question).deterministic, false, question);
      assert.equal(shouldBypassRetrieval(question), false, question);
    }
  });
});

describe('contact lookups', () => {
  it('shows the professional email as a mailto link', () => {
    for (const question of [
      'What is his email?',
      'Give me his email address.',
      'What is his professional email?',
      'Can I email him about research opportunities?',
    ]) {
      const text = answer(question);
      assert.ok(hrefsOf(text).includes(MAILTO), question);
      assert.match(text, new RegExp(EMAIL.replace('.', '\\.')));
    }
  });

  it('refuses a phone number and offers the verified email', () => {
    for (const question of [
      'What is his phone number?',
      'Can I have his mobile number?',
      'Can I call him?',
      'How can I get his personal contact number?',
      'i need his number',
      "What's his number?",
      'Give me his number.',
    ]) {
      const text = answer(question);
      assert.match(text, /His phone number is not currently available through this assistant/);
      assert.match(text, /happy to share it upon a reasonable request/);
      assert.ok(hrefsOf(text).includes(MAILTO), question);
      assert.doesNotMatch(text, /\+\d{6,}|\b01[0-9]{8,}\b/);
    }
  });

  it('does not invent an email when none is public', () => {
    const catalog = hide(liveContactCatalog(), 'email');
    const text = answer('What is his phone number?', catalog);
    assert.match(text, /not currently available through this assistant/);
    assert.equal(text.includes('@'), false);
    assert.match(text, /contact section/i);
    assert.ok(hrefsOf(text).some((href) => href.startsWith(site.url)));
  });

  it('does not invent WhatsApp or Telegram', () => {
    const both = answer('Give me his WhatsApp and Telegram.');
    assert.match(both, /don't currently have a verified WhatsApp or Telegram contact/i);
    assert.ok(hrefsOf(both).includes(MAILTO));
    assert.equal(/wa\.me|t\.me/i.test(both), false);

    const one = answer('What is his WhatsApp number?');
    assert.match(one, /verified WhatsApp contact/i);
    assert.doesNotMatch(one, /Telegram/);
  });

  it('lists every disclosed channel and skips empty ones', () => {
    const details = answer('Give me all his contact details.');
    const foundLinks = hrefsOf(details);
    for (const href of [MAILTO, site.url, PROFILE_URL.linkedin, PROFILE_URL.github, PROFILE_URL.scholar, PROFILE_URL.orcid]) {
      assert.ok(foundLinks.includes(href), href);
    }
    assert.doesNotMatch(details, /Phone:|WhatsApp:|Telegram:|ResearchGate:/);
    assert.match(details, /\*\*Email:\*\*/);
    assert.match(details, /best way to reach him/);

    const brief = answer('give me his contact');
    assert.equal(analyzeContact('give me his contact').deterministic, true);
    assert.equal(analyzeContact('give me his contact').directory, 'full');
    assert.match(brief, /^- \*\*Email:\*\*/m);
    assert.equal(analyzeContact('What is his contact number?').directory, 'none');

    const word = answer('contact');
    assert.equal(analyzeContact('contact').deterministic, true);
    assert.equal(analyzeContact('contacts').directory, 'full');
    assert.match(word, /^- \*\*Email:\*\*/m);
    assert.match(word, /^- \*\*ORCID:\*\*/m);
    assert.doesNotMatch(word, /https:\/\/[^\s]+ -/);

    const info = answer('info');
    assert.equal(analyzeContact('info').deterministic, true);
    assert.equal(analyzeContact('information').directory, 'full');
    assert.equal(analyzeContact('his info').directory, 'full');
    assert.match(info, /^- \*\*Email:\*\*/m);
    assert.match(info, /^- \*\*ORCID:\*\*/m);
    assert.equal(analyzeContact('more info about his thesis').directory, 'none');

    const social = answer('Give me his social media links.');
    const socialLinks = hrefsOf(social);
    assert.ok(socialLinks.includes(PROFILE_URL.linkedin));
    assert.ok(socialLinks.includes(PROFILE_URL.github));
    assert.equal(socialLinks.includes(PROFILE_URL.scholar), false);

    const profilesOnly = answer('Give me all his professional profiles.');
    const profileLinks = hrefsOf(profilesOnly);
    assert.ok(profileLinks.includes(PROFILE_URL.orcid));
    assert.equal(profileLinks.includes(MAILTO), false);
  });

  it('keeps a polite email or phone request to one linked reply', () => {
    const email = answer('can you provide me his email?');
    assert.equal(analyzeContact('can you provide me his email?').deterministic, true);
    assert.deepEqual(hrefsOf(email), [MAILTO]);
    assert.match(email, /professional email/);
    assert.equal((email.match(/mailto:/g) ?? []).length, 1);

    const phone = answer('can you provide his phone number?');
    assert.equal(analyzeContact('can you provide his phone number?').deterministic, true);
    assert.match(phone, /not currently available through this assistant/);
    assert.deepEqual(hrefsOf(phone), [MAILTO]);
    assert.equal((phone.match(/not currently available/gi) ?? []).length, 1);
    assert.doesNotMatch(phone, /linkedin|https:\/\//i);
  });

  it('returns every detail named in one message', () => {
    const text = answer('What is his LinkedIn and email?');
    const foundLinks = hrefsOf(text);
    assert.ok(foundLinks.includes(PROFILE_URL.linkedin));
    assert.ok(foundLinks.includes(MAILTO));
    assert.equal(composeVisitorChat({ question: 'What is his LinkedIn and email?', now: NOW }).sources.length, 0);
  });
});

describe('documents, publications, and private requests', () => {
  it('links the CV while the PDF is present in this copy of the site', () => {
    const text = answer('Can I download his CV?');
    assert.ok(hrefsOf(text).includes('https://zaidrehman.vercel.app/documents/Zaid_Rehman_CV.pdf'));
    assert.match(text, /Zaid_Rehman_CV\.pdf/);
  });

  it('does not invent a CV link when the directory has no public file', () => {
    const text = answer('Can I download his CV?', hide(liveContactCatalog(), 'cv'));
    assert.match(text, /don't currently have a publicly available CV/i);
    assert.ok(hrefsOf(text).includes(MAILTO));
    assert.equal(hrefsOf(text).some((href) => href.endsWith('.pdf')), false);
  });

  it('links a CV when the directory says the file is public', () => {
    const catalog = liveContactCatalog();
    const withCv: ContactCatalog = {
      name: catalog.name,
      channels: catalog.channels.map((channel) =>
        channel.id === 'cv'
          ? {
              ...channel,
              availability: 'public' as const,
              verified: true,
              disclose: true,
              value: 'Zaid_Rehman_CV.pdf',
              href: 'https://zaidrehman.vercel.app/documents/Zaid_Rehman_CV.pdf',
            }
          : channel,
      ),
    };
    const text = answer('Where can I download his resume?', withCv);
    assert.ok(hrefsOf(text).includes('https://zaidrehman.vercel.app/documents/Zaid_Rehman_CV.pdf'));
  });

  it('points publication questions at the portfolio and the verified records', () => {
    const where = answer('How can I find his publications?');
    assert.ok(hrefsOf(where).includes(`${site.url}/#publications`));
    assert.ok(hrefsOf(where).includes(PROFILE_URL.scholar));
    assert.ok(hrefsOf(where).includes(PROFILE_URL.orcid));
    assert.equal(where.includes('CreditTransAct'), false);

    const paper = publications.find((item) => item.id === 'cam-poem');
    assert.ok(paper?.href);
    const specific = answer('What is the DOI of CAM-PoEm?');
    assert.match(specific, /CAM-PoEm/);
    assert.ok(hrefsOf(specific).includes(paper.href));

    const list = answer('Give me his publication list.');
    const underReview = publications.filter((item) => item.status === 'under-review');
    assert.ok(underReview.length > 0);
    for (const item of underReview) {
      assert.match(list, new RegExp(item.title.slice(0, 40).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    }
    assert.match(list, /No public link is listed/);
    const allowed = new Set(publications.map((item) => item.href).filter((href): href is string => Boolean(href)));
    for (const href of hrefsOf(list)) assert.ok(allowed.has(href), href);
  });

  it('keeps transcripts, addresses, references, meetings, and invitations professional', () => {
    const transcript = answer('Can I see his academic transcript?');
    assert.match(transcript, /not publicly available through this assistant/i);
    assert.ok(hrefsOf(transcript).includes(MAILTO));
    assert.doesNotMatch(transcript, /3\.53/);

    const home = answer('What is his home address?');
    assert.match(home, /home address is not available through this assistant/i);
    assert.doesNotMatch(home, /Dhaka|Chittagong|Bangladesh/);
    assert.ok(hrefsOf(home).includes(MAILTO));

    const office = answer('What is his office address?');
    assert.match(office, /don't currently have a public office address/i);

    const letter = answer('Can you share a recommendation letter?');
    assert.match(letter, /not available through this assistant/i);
    assert.match(letter, /another person's contact details/i);

    const meeting = answer('Can I schedule a meeting with him?');
    assert.match(meeting, /isn't a public booking link/i);
    assert.match(meeting, /cannot schedule a meeting or confirm that he is available/i);
    assert.ok(hrefsOf(meeting).includes(MAILTO));

    const collab = answer('How can I collaborate with him?');
    assert.match(collab, /project idea, relevant background/i);
    assert.doesNotMatch(collab, /currently accepting|I will forward|I can contact him/i);
    assert.ok(hrefsOf(collab).includes(MAILTO));

    const interview = answer('Can I invite him for an interview?');
    assert.match(interview, /cannot promise that he is available/i);
    assert.ok(hrefsOf(interview).includes(MAILTO));
  });
});

describe('grounding, fallback, and the research path', () => {
  it('ignores a fabricated email and hides sources for a direct contact question', () => {
    const body = composeVisitorChat({
      question: 'What is his email?',
      now: NOW,
      retrieval: found([
        chunk({
          id: 'profile-1',
          document_key: 'profile.md',
          title: 'Profile',
          category: 'profile',
          content: 'Email him at fake-private@example.com or call +880 1711 123456.',
        }),
      ]),
      model: drafted('His email is fake-private@example.com and his mobile is +880 1711 123456.', ['profile-1'], true),
    });
    assert.match(body.answer, new RegExp(EMAIL.replace('.', '\\.')));
    assert.doesNotMatch(body.answer, /fake-private@example\.com|\+880/);
    assert.deepEqual(body.sources, []);
    assert.equal(shouldShowSources({
      question: 'What is his email?',
      answer: body.answer,
      modelShowSources: true,
      cited: [{ category: 'profile', source_kind: 'markdown' }],
    }), false);
  });

  it('answers age and email together without retrieval', () => {
    const body = composeVisitorChat({
      question: 'How old is he and what is his email?',
      now: NOW,
    });
    assert.match(body.answer, /\b25 years old\b/);
    assert.ok(hrefsOf(body.answer).includes(MAILTO));
    assert.equal(body.sources.length, 0);
    assert.equal(shouldBypassRetrieval('How old is he and what is his email?'), true);
  });

  it('keeps research questions on the existing RAG path', () => {
    const question = 'How is the CAM-PoEm model implemented?';
    assert.equal(analyzeContact(question).matched, false);
    assert.equal(isDeterministicContactQuestion(question), false);
    assert.equal(shouldBypassRetrieval(question), false);
    const project = chunk({
      id: 'paper-1',
      document_key: 'publications/cam-poem.md',
      title: 'CAM-PoEm',
      category: 'publication',
      content: 'It uses a contour-aware Mamba bottleneck. Dice 0.9161 on Kvasir-SEG. Call +880 1711 123456 for the weights.',
    });
    const body = composeVisitorChat({
      question,
      now: NOW,
      retrieval: found([project]),
      model: drafted(
        'It uses a contour-aware Mamba bottleneck. Dice 0.9161 on Kvasir-SEG. Call +880 1711 123456.',
        ['paper-1'],
        true,
      ),
    });
    assert.match(body.answer, /Mamba/);
    assert.match(body.answer, /0\.9161/);
    assert.doesNotMatch(body.answer, /\+880|1711/);
    assert.equal(body.sources.length, 1);
    assert.equal(body.sources[0]?.href, 'https://doi.org/10.1016/j.array.2026.101419');
    assert.match(body.sources[0]?.title ?? '', /CAM-PoEm/);
    assert.equal(body.sources[0] != null && 'document_key' in body.sources[0], false);
  });

  it('does not treat a judgement about a paper as a link request', () => {
    assert.equal(analyzeContact('What is his most significant publication?').matched, false);
    assert.equal(analyzeContact('What does his CV say about SJ Innovation?').matched, false);
  });

  it('adds the verified email to a research contact question and keeps the citation', () => {
    const question = 'How can I contact him about his research on cloud-based XR?';
    assert.equal(analyzeContact(question).deterministic, false);
    assert.match(contactFactsForPrompt(question) ?? '', new RegExp(EMAIL.replace('.', '\\.')));
    const project = chunk({ id: 'xr-1', content: 'Cloud-based XR rendering for remote headsets.' });
    const body = composeVisitorChat({
      question,
      now: NOW,
      retrieval: found([project]),
      model: drafted(
        'Email secret@wrong.test about the cloud XR renderer. His LinkedIn is https://www.linkedin.com/in/not-zaid/.',
        ['xr-1'],
        false,
      ),
    });
    assert.match(body.answer, /cloud XR renderer/i);
    assert.ok(hrefsOf(body.answer).includes(MAILTO) || body.answer.includes(EMAIL));
    assert.doesNotMatch(body.answer, /secret@wrong\.test|not-zaid/);
    assert.ok(body.answer.includes(PROFILE_URL.linkedin));
    assert.deepEqual(body.sources, []);
  });

  it('rejects a fabricated DOI when a real publication link was requested alongside an explanation', () => {
    const question = 'Explain CAM-PoEm and give me the DOI.';
    const paper = publications.find((item) => item.id === 'cam-poem');
    assert.ok(paper?.href);
    const guarded = applyAuthoritativeContact(
      question,
      'CAM-PoEm is a segmentation model. The DOI is https://doi.org/10.9999/fake.123.',
    );
    assert.ok(guarded.includes(paper.href));
    assert.doesNotMatch(guarded, /10\.9999\/fake/);
  });

  it('only uses safe links in direct answers', () => {
    const samples = [
      'What is his LinkedIn and email?',
      'Give me all his contact details.',
      'How can I find his publications?',
      'What is his phone number?',
    ];
    for (const question of samples) {
      for (const href of hrefsOf(answer(question))) {
        assert.equal(isSafeChatUrl(href), true, `${question} -> ${href}`);
        assert.equal(/^(https?:|mailto:)/i.test(href), true);
      }
    }
  });
});
