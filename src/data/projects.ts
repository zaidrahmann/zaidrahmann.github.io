export interface ProjectLink {
  label: string;
  href: string;
}

export interface ProjectItem {
  title: string;
  summary: string;
  note?: string;
  keywords: string[];
  links: ProjectLink[];
}

export const projects: ProjectItem[] = [
  {
    title: "CAM-PoEm",
    summary:
      "Undergraduate thesis research on gastrointestinal polyp segmentation, later published in Array. The model pairs a multi-kernel positional encoder with a contour-aware Mamba bottleneck so boundary cues enter the state-space readout. The implementation is a PyTorch training and evaluation pipeline.",
    note: "Public source code has not been released yet.",
    keywords: ["PyTorch", "Mamba", "Medical image segmentation"],
    links: [
      {
        label: "Paper",
        href: "https://doi.org/10.1016/j.array.2026.101419",
      },
    ],
  },
  {
    title: "Skill-gap framework for computing education",
    summary:
      "Current research at CUET with Professor Dr. Mohammad Shamsul Arefin. We are using a survey of students, faculty, and industry professionals to describe gaps between computing education and expected competencies. The analysis combines statistics, clustering, and association rule mining.",
    note: "A manuscript from this project is under review.",
    keywords: ["Survey research", "Clustering", "Association rule mining"],
    links: [],
  },
  {
    title: "Federated detection of feature envy",
    summary:
      "Conference research on the feature-envy code smell. With collaborators at CUET, I worked on federated MLP and hybrid models that keep training data distributed, set against a survey of earlier detection methods.",
    keywords: ["Federated learning", "Software engineering", "Privacy"],
    links: [
      {
        label: "Paper",
        href: "https://doi.org/10.1109/icecte69292.2026.11429407",
      },
    ],
  },
  {
    title: "Predictive resource adaptation for cloud-assisted XR",
    summary:
      "An early research direction: predicting workload so a cloud-assisted extended reality system can adjust compute and network resources before quality falls. I am scoping the problem. Notes and any results will be added as the work takes shape.",
    note: "No repository yet.",
    keywords: ["Cloud computing", "Workload prediction", "Extended reality"],
    links: [],
  },
  {
    title: "LLM systems for CollabAI and operational risk",
    summary:
      "Industry work on CollabAI at SJ Innovation, an open-source, self-hosted AI operation platform for small and medium-sized businesses, and on operational-risk applications at Sysonex. The systems use model routing, caching, FastAPI services, retrieval, and workflow automation with n8n and webhooks.",
    note: "Built for employers. The source is not public.",
    keywords: ["Large language models", "FastAPI", "Redis", "n8n"],
    links: [],
  },
  {
    title: "DocuMind-RAG",
    summary:
      "A multilingual retrieval-augmented generation pipeline written without a framework library. It covers PDF ingestion, chunking, FAISS retrieval, cross-encoder reranking, and a FastAPI interface for grounded question answering.",
    keywords: ["Retrieval-augmented generation", "FAISS", "FastAPI"],
    links: [
      {
        label: "Code",
        href: "https://github.com/zaidrahmann/DocuMind-RAG",
      },
    ],
  },
  {
    title: "FitHoba",
    summary:
      "A web application that turns a health profile into diet and workout suggestions through an external language-model API, with the profile and plan data stored in the application.",
    keywords: ["MongoDB", "Express", "React", "Node.js"],
    links: [
      {
        label: "Code",
        href: "https://github.com/zaidrahmann/FitHoba",
      },
    ],
  },
];
