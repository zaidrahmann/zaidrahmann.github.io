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
    role: "Junior AI Engineer",
    organization: "Sysonex",
    location: "Dhaka, Bangladesh",
    dates: "July 2026 – Present",
    kind: "Industry",
    summary:
      "I work on language-model applications: fine-tuning on historical risk and incident data, model routing, FastAPI services, Redis caching, and observability. Infrastructure and inference changes in this work have reduced cost by about $800 a month.",
  },
  {
    role: "Research Assistant",
    organization: "Chittagong University of Engineering and Technology",
    organizationHref: "https://cuet.ac.bd/",
    location: "Chattogram, Bangladesh",
    dates: "June 2026 – Present",
    kind: "Research",
    summary:
      "In the Department of Computer Science and Engineering, I work with Professor Dr. Mohammad Shamsul Arefin on a skill-gap framework. The evidence is a survey of more than 900 responses from students, faculty, and industry professionals, covering competencies, employability, and career preferences. My work includes data collection, preprocessing, statistical analysis, clustering, association rule mining, and analytical reporting.",
  },
  {
    role: "Junior AI Solutions Engineer",
    organization: "SJ Innovation LLC",
    organizationHref: "https://sjinnovation.com/",
    location: "Dhaka, Bangladesh",
    dates: "December 2025 – July 2026",
    kind: "Industry",
    summary:
      "I contributed to CollabAI, an AI-backed system for enterprise risk management. The work included LLM API integration, context compression, model routing, caching, and workflow automation with n8n, webhooks, and REST APIs. It lowered LLM API expenditure by about 20–35%, and some automated workflows ran up to 60% faster.",
  },
];
