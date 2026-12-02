export interface ExperienceItem {
  role: string;
  organization: string;
  organizationHref?: string;
  location: string;
  dates: string;
  kind: "Research" | "Industry";
  summary: string;
}

export const experience: ExperienceItem[] = [
  {
    role: "AI Engineer",
    organization: "Sysonex",
    organizationHref: "https://sysonex.com/",
    location: "Ontario, Canada (Remote)",
    dates: "July 2026 – Present",
    kind: "Industry",
    summary:
      "Building language-model applications for operational risk: fine-tuning on historical incident data, model routing, FastAPI services, Redis caching, and observability. Infrastructure and inference changes have reduced costs by about $800 a month.",
  },
  {
    role: "Research Assistant",
    organization: "Chittagong University of Engineering and Technology",
    organizationHref: "https://cuet.ac.bd/",
    location: "Chattogram, Bangladesh",
    dates: "June 2026 – Present",
    kind: "Research",
    summary:
      "Working with Prof. Dr. Mohammad Shamsul Arefin in the Department of Computer Science and Engineering on a skill-gap study for undergraduate computing education. The evidence base is a survey of more than 900 responses from students, faculty, and industry professionals. A manuscript is under review.",
  },
  {
    role: "Junior AI Solutions Engineer",
    organization: "SJ Innovation LLC",
    organizationHref: "https://sjinnovation.com/",
    location: "Dhaka, Bangladesh",
    dates: "December 2025 – July 2026",
    kind: "Industry",
    summary:
      "Contributed to CollabAI, an AI-backed system for enterprise risk management. Work included LLM API integration, context compression, model routing, caching, and workflow automation with n8n, webhooks, and REST APIs. LLM API expenditure fell by about 20–35%, and some automated workflows ran up to 60% faster.",
  },
];
