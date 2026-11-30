export type PublicationKind = "journal" | "conference";
export type PublicationStatus = "published" | "accepted" | "under-review";

export interface Publication {
  id: string;
  title: string;
  authors: string[];
  venue: string;
  year: number | null;
  kind: PublicationKind;
  status: PublicationStatus;
  /** Proceedings pages, only when confirmed. */
  pages?: string;
  summary: string;
  /** Verified quantitative results. Keep these attached to this paper only. */
  results?: string;
  href?: string;
  hrefLabel?: string;
}

/**
 * Published and accepted records were checked against Crossref or the journal page.
 * The two under-review manuscripts are taken from the CV. They have no public DOI,
 * so none is shown.
 *
 * To add a paper, append an object to this array. Journal and conference items are
 * grouped automatically. Use status "under-review" for manuscripts not yet accepted.
 */
export const publications: Publication[] = [
  {
    id: "cam-poem",
    title:
      "CAM-PoEm: Contour-guided state–space modeling with multi-scale positional encoding for gastrointestinal polyp segmentation",
    authors: [
      "Fabliha Afaf Sarwar",
      "Abdullah All Jilan",
      "Zaid Rehman",
      "Md. Farhadul Islam",
      "Jannatun Noor Mukta",
    ],
    venue: "Array (Elsevier), vol. 32, art. 101419",
    year: 2026,
    kind: "journal",
    status: "published",
    summary:
      "A segmentation model for gastrointestinal polyps. A contour-aware Mamba bottleneck brings boundary cues into the state-space readout, and a multi-kernel positional encoder represents polyp structure at more than one scale.",
    results:
      "4.96 million parameters and 51.10 GFLOPs. Dice 0.9161 on Kvasir-SEG, 0.8827 on PolypGen, 0.9150 on CVC-ClinicDB, and 0.8831 on CVC-ColonDB.",
    href: "https://doi.org/10.1016/j.array.2026.101419",
    hrefLabel: "DOI",
  },
  {
    id: "spark-nids",
    title:
      "Optimized random forest framework for big data-driven network intrusion detection with SparkML",
    authors: [
      "Mohammed Borhan Uddin",
      "Mohammad Shamsul Arefin",
      "Jannatul Ferdaus",
      "Zaid Rehman",
    ],
    venue: "Bulletin of Electrical Engineering and Informatics",
    year: 2026,
    kind: "journal",
    status: "accepted",
    summary:
      "A SparkML pipeline for network intrusion detection that compares several classifiers on a large flow collection and tunes a random-forest threshold toward high attack recall.",
    href: "https://beei.org/index.php/EEI/article/view/13925",
    hrefLabel: "Article",
  },
  {
    id: "burn-depth",
    title:
      "Modern Imaging and Learning Methods for Burn-Depth Assessment: A Structured Review",
    authors: [
      "Atiya Masuda Siddika",
      "Zaid Rehman",
      "Md. Fahmidul Hoque",
      "Mohammad Shamsul Arefin",
      "Pranab Kumar Dhar",
    ],
    venue:
      "5th International Conference on Electrical, Computer and Telecommunication Engineering (ICECTE), IEEE",
    year: 2026,
    kind: "conference",
    status: "published",
    summary:
      "A structured review of imaging modalities, preprocessing, and learning models used to judge burn depth, with a taxonomy connecting those pieces and a short experiment on preprocessing.",
    href: "https://doi.org/10.1109/icecte69292.2026.11429352",
    hrefLabel: "DOI",
  },
  {
    id: "feature-envy",
    title:
      "Privacy-Aware Feature Envy Detection through Survey-Driven Federated Learning: Fed-MLP and Fed-Hybrid Architectures",
    authors: [
      "Atiya Masuda Siddika",
      "Zaid Rehman",
      "Mohammad Shamsul Arefin",
    ],
    venue:
      "5th International Conference on Electrical, Computer and Telecommunication Engineering (ICECTE), IEEE",
    year: 2026,
    kind: "conference",
    status: "published",
    summary:
      "A study of feature-envy detection that surveys existing methods and then trains federated MLP and hybrid models, so the underlying project data do not have to be pooled.",
    href: "https://doi.org/10.1109/icecte69292.2026.11429407",
    hrefLabel: "DOI",
  },
  {
    id: "credittransact",
    title:
      "CreditTransAct: A Credit Card Fraud Data Generation Framework with Distributed Storage and Predictive Model Evaluation",
    authors: [
      "Sidratul Muntaha",
      "Swarup Dewanjee",
      "Mohammad Shamsul Arefin",
      "Zaid Rehman",
      "Mahfuzulhoq Chowdhury",
      "Abul Masud Ahmad Muztaba",
    ],
    venue:
      "10th International Conference on I-SMAC (IoT in Social, Mobile, Analytics and Cloud), IEEE",
    year: 2026,
    pages: "1729–1736",
    kind: "conference",
    status: "published",
    summary:
      "A framework for generating credit-card transaction data, keeping it in distributed storage, and evaluating predictive models against that data.",
    href: "https://doi.org/10.1109/i-smac70384.2026.11747227",
    hrefLabel: "DOI",
  },
  {
    id: "cse-questions",
    title:
      "Developing a Framework for Evaluating the Quality of Undergraduate Computer Science and Engineering Examination Questions at the Universities of Bangladesh",
    authors: [
      "Mohammad Shafiqul Islam",
      "Mohammed Borhan Uddin",
      "Zaid Rehman",
      "Mohammad Shamsul Arefin",
    ],
    venue:
      "10th International Conference on I-SMAC (IoT in Social, Mobile, Analytics and Cloud), IEEE",
    year: 2026,
    pages: "1689–1696",
    kind: "conference",
    status: "published",
    summary:
      "A framework for assessing the quality of undergraduate computer science and engineering examination questions in Bangladeshi universities.",
    href: "https://doi.org/10.1109/i-smac70384.2026.11747476",
    hrefLabel: "DOI",
  },
  {
    id: "bdroadrisk",
    title:
      "BDRoadRisk: A Scalable Framework for Traffic Accident Severity Data Generation and Predictive Modeling",
    authors: [
      "Swarup Dewanjee",
      "Sidratul Muntaha",
      "Mohammad Shamsul Arefin",
      "Zaid Rehman",
      "Mahfuzulhoq Chowdhury",
      "Abul Masud Ahmad Muztaba",
    ],
    venue:
      "10th International Conference on I-SMAC (IoT in Social, Mobile, Analytics and Cloud), IEEE",
    year: 2026,
    pages: "266–273",
    kind: "conference",
    status: "published",
    summary:
      "A framework for generating traffic-accident severity data and for predictive modeling of severity.",
    href: "https://doi.org/10.1109/i-smac70384.2026.11747566",
    hrefLabel: "DOI",
  },
  {
    id: "skill-assessment",
    title:
      "Developing a Framework for Technical Skill Assessment and Career Readiness among Undergraduate Computing Students",
    authors: [
      "Zaid Rehman",
      "Mohammed Borhan Uddin",
      "Md. Hasan Imam Bijoy",
      "Mohammad Shamsul Arefin",
    ],
    venue: "Education and Information Technologies",
    year: null,
    kind: "journal",
    status: "under-review",
    summary:
      "A manuscript on technical skill assessment and career readiness for undergraduate computing students, written from the current survey project at CUET.",
  },
  {
    id: "spark-xgboost",
    title:
      "An Explainable Two-Stage SparkXGBoost Framework for Detecting Rare Attack Classes in Large-Scale Network Intrusion Detection",
    authors: [
      "Mohammed Borhan Uddin",
      "Mohammad Shamsul Arefin",
      "Zaid Rehman",
      "Riadul Islam Rabbi",
      "Tze Hui Liew",
    ],
    venue: "PeerJ",
    year: null,
    kind: "journal",
    status: "under-review",
    summary:
      "A manuscript on a two-stage SparkXGBoost detector for rare attack classes in large-scale intrusion detection, with attention to explanation.",
  },
];

export const publicationGroups: { label: string; items: Publication[] }[] = [
  {
    label: "Journal articles",
    items: publications.filter(
      (item) => item.kind === "journal" && item.status !== "under-review",
    ),
  },
  {
    label: "Conference papers",
    items: publications.filter(
      (item) => item.kind === "conference" && item.status !== "under-review",
    ),
  },
  {
    label: "Under review",
    items: publications.filter((item) => item.status === "under-review"),
  },
];

/** IDs of the three publications shown on the homepage. */
export const selectedPublicationIds = ["cam-poem", "spark-nids", "feature-envy"];

export const selectedPublications = selectedPublicationIds
  .map((id) => publications.find((p) => p.id === id))
  .filter((p): p is Publication => p !== undefined);
