export interface ResearchTheme {
  number: string;
  title: string;
  summary: string;
  keywords: string[];
}

export const researchThemes: ResearchTheme[] = [
  {
    number: "01",
    title: "Medical image analysis",
    summary:
      "Segmentation is the medical-imaging problem I have worked on most directly, through a state-space model for gastrointestinal polyps. I am interested in architectures that respect boundaries, including Mamba-style models, and in representations that stay accurate without becoming large.",
    keywords: [
      "Medical image segmentation",
      "Deep learning architectures",
      "State-space models",
      "Mamba",
      "Efficient representation learning",
    ],
  },
  {
    number: "02",
    title: "Efficient and reliable AI systems",
    summary:
      "Making large language models cheaper and more predictable to run sits between systems work and learning research. I want to study inference, parameter-efficient fine-tuning, retrieval-augmented generation, and the conditions under which these systems can be relied on.",
    keywords: [
      "Large language models",
      "Inference and optimization",
      "Parameter-efficient fine-tuning",
      "Retrieval-augmented generation",
      "Trustworthy AI",
    ],
  },
  {
    number: "03",
    title: "Distributed systems and cloud computing",
    summary:
      "I am interested in how compute is assigned when demand changes quickly: workload prediction, predictive autoscaling, and cloud support for extended reality. This is a direction I am beginning to study, starting from systems questions that have come up in applied work.",
    keywords: [
      "Distributed computing",
      "Cloud resource management",
      "Predictive autoscaling",
      "Workload prediction",
      "Cloud-assisted extended reality",
    ],
  },
  {
    number: "04",
    title: "Privacy-preserving and federated learning",
    summary:
      "Collaborative work on feature-envy detection asked whether a useful model can be trained while the underlying data stay where they are. I want to keep working on privacy-aware learning, and on explanations for models trained in that setting.",
    keywords: [
      "Federated learning",
      "Privacy-aware machine learning",
      "Explainable AI",
      "Reliable machine learning",
    ],
  },
];
