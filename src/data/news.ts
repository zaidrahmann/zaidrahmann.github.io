export interface NewsPart {
  text: string;
  href?: string;
}

export interface NewsItem {
  date: string;
  parts: NewsPart[];
}

/**
 * Newest first. Add a row here; the News section renders this list as-is.
 * Dates are only set when a public record or the CV gives a month.
 */
export const news: NewsItem[] = [
  {
    date: "Nov 2026",
    parts: [
      { text: "“" },
      {
        text: "CAM-PoEm",
        href: "https://doi.org/10.1016/j.array.2026.101419",
      },
      {
        text: "” is published in Array (Elsevier).",
      },
    ],
  },
  {
    date: "Sep 2026",
    parts: [
      { text: "Three papers appear in the proceedings of I-SMAC 2026: " },
      {
        text: "CreditTransAct",
        href: "https://doi.org/10.1109/i-smac70384.2026.11747227",
      },
      { text: ", " },
      {
        text: "examination-question quality",
        href: "https://doi.org/10.1109/i-smac70384.2026.11747476",
      },
      { text: ", and " },
      {
        text: "BDRoadRisk",
        href: "https://doi.org/10.1109/i-smac70384.2026.11747566",
      },
      { text: "." },
    ],
  },
  {
    date: "Jul 2026",
    parts: [
      { text: "Joined " },
      {
        text: "Sysonex",
        href: "https://sysonex.com/",
      },
      {
        text: " as an AI Engineer, working on language-model systems for operational risk.",
      },
    ],
  },
  {
    date: "Jun 2026",
    parts: [
      { text: "Started as a research assistant at " },
      {
        text: "Chittagong University of Engineering and Technology",
        href: "https://cuet.ac.bd/",
      },
      { text: ", with " },
      {
        text: "Professor Dr. Mohammad Shamsul Arefin",
        href: "https://cuet.ac.bd/profile/faculty-member/prof-dr-mohammad-shamsul-arefin",
      },
      { text: "." },
    ],
  },
  {
    date: "Jan 29, 2026",
    parts: [
      { text: "Two papers are published at ICECTE 2026: " },
      {
        text: "a structured review of burn-depth assessment",
        href: "https://doi.org/10.1109/icecte69292.2026.11429352",
      },
      { text: ", and " },
      {
        text: "privacy-aware feature-envy detection",
        href: "https://doi.org/10.1109/icecte69292.2026.11429407",
      },
      { text: "." },
    ],
  },
];
