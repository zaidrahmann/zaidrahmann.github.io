import { site } from "./site";

export interface ExperienceSummaryPart {
  text: string;
  href?: string;
  /** Person names use the same style as the About section. */
  person?: boolean;
}

export interface ExperienceItem {
  role: string;
  organization: string;
  organizationHref?: string;
  location: string;
  dates: string;
  kind: "Research" | "Industry";
  summary: ExperienceSummaryPart[];
}

const arefin = site.mentors.find((mentor) => mentor.name === "Prof. Dr. Mohammad Shamsul Arefin");

export const experience: ExperienceItem[] = [
  {
    role: "AI Engineer",
    organization: "Sysonex",
    organizationHref: "https://sysonex.com/",
    location: "Ontario, Canada (Remote)",
    dates: "July 2026 – Present",
    kind: "Industry",
    summary: [
      {
        text: "Building language-model applications for operational risk: fine-tuning on historical incident data, model routing, FastAPI services, Redis caching, and observability. Infrastructure and inference changes have reduced costs by about $800 a month.",
      },
    ],
  },
  {
    role: "Research Assistant",
    organization: "Chittagong University of Engineering and Technology",
    organizationHref: "https://cuet.ac.bd/",
    location: "Chattogram, Bangladesh",
    dates: "June 2026 – Present",
    kind: "Research",
    summary: [
      { text: "Working with " },
      {
        text: "Prof. Dr. Mohammad Shamsul Arefin",
        href: arefin?.href,
        person: true,
      },
      {
        text: " in the Department of Computer Science and Engineering on a skill-gap study for undergraduate computing education. The evidence base is a survey of more than 900 responses from students, faculty, and industry professionals. A manuscript is under review.",
      },
    ],
  },
  {
    role: "Junior AI Solutions Engineer",
    organization: "SJ Innovation LLC",
    organizationHref: "https://sjinnovation.com/",
    location: "Dhaka, Bangladesh",
    dates: "December 2025 – July 2026",
    kind: "Industry",
    summary: [
      { text: "Contributed to " },
      { text: "CollabAI", href: "https://collabai.software/" },
      {
        text: ", an open-source, self-hosted AI operation platform for small and medium-sized businesses. Work included LLM API integration, context compression, model routing, caching, and workflow automation with n8n, webhooks, and REST APIs. LLM API expenditure fell by about 20–35%, and some automated workflows ran up to 60% faster.",
      },
    ],
  },
];
