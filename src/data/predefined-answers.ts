/**
 * Approved answers for the five visitor-facing suggestion prompts.
 *
 * These strings are static. The chat path returns one of them directly and
 * does not ask a model to rewrite them. Every variant of an intent states
 * the same facts from the portfolio data.
 */

export interface PredefinedVariant {
  id: string;
  text: string;
}

export interface PredefinedIntent {
  id: string;
  question: string;
  variants: readonly PredefinedVariant[];
  /** Ids from the public resource catalog. The same list is used for every variant. */
  sourceIds: readonly string[];
}

const CAM_DOI = 'https://doi.org/10.1016/j.array.2026.101419';
const ENVY_DOI = 'https://doi.org/10.1109/icecte69292.2026.11429407';
const DOCUMIND_URL = 'https://github.com/zaidrahmann/DocuMind-RAG';
const FITHOBA_URL = 'https://github.com/zaidrahmann/FitHoba';

export const predefinedIntents: readonly PredefinedIntent[] = [
  {
    id: 'research-overview',
    question: "Tell me about Zaid's research.",
    sourceIds: ['publication:cam-poem', 'publication:feature-envy'],
    variants: [
      {
        id: 'research-overview-1',
        text: [
          "Zaid's research spans four areas: medical image analysis, efficient and reliable AI, distributed systems and cloud computing, and privacy-preserving and federated learning.",
          `His published work includes [CAM-PoEm](${CAM_DOI}), a gastrointestinal polyp segmentation paper, and a federated feature-envy detection study using Fed-MLP and Fed-Hybrid models ([IEEE paper](${ENVY_DOI})). He is also working on a skill-gap study at CUET with Prof. Dr. Mohammad Shamsul Arefin, based on more than 900 survey responses. The manuscript is under review.`,
        ].join('\n\n'),
      },
      {
        id: 'research-overview-2',
        text: [
          'His most established research is in medical image analysis. CAM-PoEm, his polyp segmentation paper, was published in *Array* (Elsevier). He has also published work on federated feature-envy detection using Fed-MLP and Fed-Hybrid models.',
          'Currently, he is involved in a CUET study examining skill gaps in undergraduate computing education. Beyond these projects, his interests include efficient AI systems, cloud computing and privacy-preserving machine learning.',
          `Papers: [CAM-PoEm](${CAM_DOI}) · [Federated feature-envy detection](${ENVY_DOI}).`,
        ].join('\n\n'),
      },
      {
        id: 'research-overview-3',
        text: 'One of his main research projects is CAM-PoEm, published in *Array*, which applies a contour-aware Mamba architecture to gastrointestinal polyp segmentation. Another published project explores federated feature-envy detection using Fed-MLP and Fed-Hybrid.\n\nHe is currently working with Prof. Dr. Mohammad Shamsul Arefin at CUET on a skill-gap study supported by more than 900 survey responses. His broader interests extend to reliable AI, distributed computing and privacy-preserving learning.',
      },
      {
        id: 'research-overview-4',
        text: [
          "Zaid's research combines published machine-learning work with ongoing educational research. At CUET, he is studying skill gaps in undergraduate computing education with Prof. Dr. Mohammad Shamsul Arefin. The study draws on more than 900 responses, and its manuscript is under review.",
          `His previous research includes [CAM-PoEm](${CAM_DOI}) on medical image segmentation and a [federated learning paper](${ENVY_DOI}) on feature-envy detection.`,
        ].join('\n\n'),
      },
      {
        id: 'research-overview-5',
        text: 'There are four broad themes in his research: medical image analysis, efficient and reliable AI systems, distributed systems and cloud computing, and privacy-preserving and federated learning.\n\nCAM-PoEm and the federated feature-envy detection paper are two published examples. His current CUET research examines computing education skill gaps using a survey of more than 900 responses. Cloud-based resource adaptation for extended reality is an emerging research direction, not a completed system.',
      },
    ],
  },
  {
    id: 'cam-poem',
    question: 'Explain the CAM-PoEm paper.',
    sourceIds: ['publication:cam-poem'],
    variants: [
      {
        id: 'cam-poem-1',
        text: [
          "CAM-PoEm is Zaid's published research on gastrointestinal polyp segmentation. It appeared in *Array* (Elsevier) in 2026, volume 32, article 101419.",
          'The model combines a multi-kernel positional encoder for multi-scale information with a contour-aware Mamba bottleneck that incorporates boundary cues. It has 4.96 million parameters and 51.10 GFLOPs.',
          'Reported Dice scores are 0.9161 on Kvasir-SEG, 0.8827 on PolypGen, 0.9150 on CVC-ClinicDB and 0.8831 on CVC-ColonDB.',
          `[Read the paper](${CAM_DOI}).`,
        ].join('\n\n'),
      },
      {
        id: 'cam-poem-2',
        text: [
          'The central idea behind CAM-PoEm is to combine multi-scale positional information with contour-aware feature modelling for polyp segmentation.',
          'It uses a multi-kernel positional encoder and a Mamba-based bottleneck that incorporates boundary information. The resulting model has 4.96M parameters and 51.10 GFLOPs, with Dice scores ranging from 0.8827 to 0.9161 across four benchmark datasets.',
          "The work began as Zaid's undergraduate thesis at BRAC University under Dr. Jannatun Noor Mukta. It was published in *Array* in 2026.",
          `[Publication DOI](${CAM_DOI}).`,
        ].join('\n\n'),
      },
      {
        id: 'cam-poem-3',
        text: [
          "CAM-PoEm is a journal paper developed from Zaid's undergraduate thesis at BRAC University, supervised by Dr. Jannatun Noor Mukta.",
          'It addresses gastrointestinal polyp segmentation through two main components: a multi-kernel positional encoder and a contour-aware Mamba bottleneck. The model contains 4.96 million parameters and achieves Dice scores of 0.9161 on Kvasir-SEG and 0.8827 on PolypGen, alongside results on CVC-ClinicDB and CVC-ColonDB.',
          'It was published in *Array* (Elsevier), volume 32, article 101419, in 2026.',
          `[Read CAM-PoEm](${CAM_DOI}).`,
        ].join('\n\n'),
      },
      {
        id: 'cam-poem-4',
        text: [
          'CAM-PoEm reports Dice scores of 0.9161 on Kvasir-SEG, 0.8827 on PolypGen, 0.9150 on CVC-ClinicDB and 0.8831 on CVC-ColonDB.',
          'These results come from a relatively compact gastrointestinal polyp segmentation model with 4.96 million parameters and 51.10 GFLOPs. Its architecture combines multi-scale positional encoding with a contour-aware Mamba bottleneck.',
          "The paper was published in *Array* in 2026 and originated from Zaid's undergraduate thesis at BRAC University.",
          `[View the publication](${CAM_DOI}).`,
        ].join('\n\n'),
      },
      {
        id: 'cam-poem-5',
        text: [
          'CAM-PoEm is a medical image segmentation paper co-authored by Fabliha Afaf Sarwar, Abdullah All Jilan, Zaid Rehman, Md. Farhadul Islam and Jannatun Noor Mukta.',
          'The study introduces a multi-kernel positional encoder and a contour-aware Mamba bottleneck for gastrointestinal polyp segmentation. It reports 4.96M parameters, 51.10 GFLOPs and competitive Dice results across Kvasir-SEG, PolypGen, CVC-ClinicDB and CVC-ColonDB.',
          'The work was published in *Array* (Elsevier), volume 32, article 101419, in 2026.',
          `[Read the paper](${CAM_DOI}).`,
        ].join('\n\n'),
      },
    ],
  },
  {
    id: 'llm-experience',
    question: 'What experience does he have with LLM systems?',
    sourceIds: [
      'project:projects/documind-rag.md:https://github.com/zaidrahmann/DocuMind-RAG',
      'project:projects/fithoba.md:https://github.com/zaidrahmann/FitHoba',
      'experience:experience/sj-innovation.md:https://collabai.software/',
    ],
    variants: [
      {
        id: 'llm-experience-1',
        text: 'Zaid currently works as an AI Engineer at Sysonex, building LLM-powered applications for operational risk and incident analysis. His work includes fine-tuning models on historical incident data, FastAPI services, model routing, Redis caching and observability. Infrastructure and inference improvements have reduced costs by approximately $800 per month.\n\nPreviously, at SJ Innovation, he worked on CollabAI, contributing to LLM integration, context compression, routing, caching and workflow automation. These improvements reduced API expenditure by approximately 20–35%.',
      },
      {
        id: 'llm-experience-2',
        text: [
          'His industry experience covers both building LLM applications and improving their production infrastructure.',
          'At Sysonex, he works on fine-tuning, model routing, FastAPI, Redis caching and observability for operational-risk applications. At SJ Innovation, he contributed to CollabAI, where LLM API expenditure fell by approximately 20–35% through improvements including context compression, routing and caching.',
          `He has also built [DocuMind-RAG](${DOCUMIND_URL}), a multilingual RAG pipeline using FAISS, cross-encoder reranking and FastAPI.`,
        ].join('\n\n'),
      },
      {
        id: 'llm-experience-3',
        text: [
          'Zaid has worked with LLMs in both professional and independent projects.',
          'His current role at Sysonex involves model fine-tuning on historical incident data and building the APIs and infrastructure around LLM-powered risk analysis. Previously, he helped improve CollabAI at SJ Innovation through model routing, caching, context compression and workflow automation.',
          `Outside work, [DocuMind-RAG](${DOCUMIND_URL}) demonstrates his experience with document ingestion, retrieval, reranking and multilingual RAG systems.`,
        ].join('\n\n'),
      },
      {
        id: 'llm-experience-4',
        text: [
          'At SJ Innovation, Zaid worked on CollabAI, an open-source, self-hosted AI operation platform for small and medium-sized businesses. He contributed to context compression, model routing, caching and automation using n8n, webhooks and REST APIs. These improvements reduced LLM API expenditure by approximately 20–35%.',
          'He now works at Sysonex on operational-risk applications, focusing on fine-tuning historical incident data, FastAPI services, Redis caching and production observability.',
          `He has also developed independent projects such as [DocuMind-RAG](${DOCUMIND_URL}).`,
        ].join('\n\n'),
      },
      {
        id: 'llm-experience-5',
        text: [
          'His LLM engineering experience includes fine-tuning, retrieval-augmented generation, inference optimization and production API development.',
          'At Sysonex, he builds LLM systems for operational-risk applications, with infrastructure and inference changes saving approximately $800 per month. At SJ Innovation, he helped reduce LLM API expenditure by 20–35% on CollabAI.',
          `He has also developed [DocuMind-RAG](${DOCUMIND_URL}), a multilingual document-retrieval pipeline, and [FitHoba](${FITHOBA_URL}), an application that uses an external language-model API for personalized diet and workout suggestions.`,
        ].join('\n\n'),
      },
    ],
  },
  {
    id: 'research-interests',
    question: 'What are his current research interests?',
    sourceIds: ['publication:cam-poem', 'publication:feature-envy'],
    variants: [
      {
        id: 'research-interests-1',
        text: 'Zaid is interested in four areas: medical image analysis, efficient and reliable AI, distributed systems and cloud computing, and privacy-preserving machine learning.\n\nHis interests within AI systems include inference optimization, parameter-efficient fine-tuning, RAG and trustworthy AI. He also wants to explore cloud resource adaptation and explainability in federated learning.\n\nHis current research appointment at CUET focuses on skill gaps in undergraduate computing education, using more than 900 survey responses.',
      },
      {
        id: 'research-interests-2',
        text: 'His interests have grown from medical image analysis into broader questions about how AI systems can become more efficient, reliable and practical.\n\nHe is particularly interested in inference optimization, parameter-efficient fine-tuning, retrieval-augmented generation, trustworthy AI and federated learning. Distributed systems and cloud computing are also emerging areas he wants to explore.\n\nAlongside these interests, he is currently working on a computing education skill-gap study at CUET with Prof. Dr. Mohammad Shamsul Arefin.',
      },
      {
        id: 'research-interests-3',
        text: 'Medical image analysis remains one of his established research areas, through CAM-PoEm. More recently, his interests have expanded toward efficient AI systems, distributed computing and privacy-preserving machine learning.\n\nSome specific topics he wants to investigate are PEFT, inference optimization, RAG reliability, trustworthy AI and explainability in federated models. He is also beginning to explore cloud resource prediction for extended reality systems.',
      },
      {
        id: 'research-interests-4',
        text: 'Zaid is particularly interested in making machine-learning systems more efficient and dependable.\n\nThat includes parameter-efficient fine-tuning, inference optimization, RAG and trustworthy AI. His other research interests are medical image analysis, cloud and distributed computing, and privacy-preserving federated learning.\n\nHis current CUET research is in computing education, where he is studying skill gaps using a survey of more than 900 responses.',
      },
      {
        id: 'research-interests-5',
        text: 'His research interests sit at the intersection of applied machine learning and AI systems.\n\nHe wants to continue exploring medical image analysis while developing deeper expertise in efficient inference, PEFT, RAG reliability and trustworthy AI. Distributed systems, cloud resource adaptation and federated learning are other areas he is interested in pursuing.\n\nHe is currently working with Prof. Dr. Mohammad Shamsul Arefin at CUET on a skill-gap study in undergraduate computing education.',
      },
    ],
  },
  {
    id: 'cloud-computing',
    question: 'Tell me about his cloud computing research.',
    sourceIds: [],
    variants: [
      {
        id: 'cloud-computing-1',
        text: 'Cloud computing is an emerging research direction for Zaid. He is interested in predicting changing workloads and adapting cloud resources before performance or user experience deteriorates.\n\nHis early research idea is predictive resource adaptation for cloud-assisted extended reality (XR). It is currently being scoped, so there is no completed system, repository or experimental result to report yet.',
      },
      {
        id: 'cloud-computing-2',
        text: 'The cloud research direction he is beginning focuses on predictive autoscaling for cloud-assisted XR systems.\n\nThe idea is to anticipate workload changes and provision resources ahead of demand, helping maintain performance and quality of experience. This is an early-stage research proposal rather than a completed implementation.',
      },
      {
        id: 'cloud-computing-3',
        text: 'Zaid wants to explore how cloud infrastructure can respond more intelligently to changing workloads, particularly in extended reality applications.\n\nHis proposed direction combines workload prediction with predictive resource allocation and autoscaling. The project is still being scoped, with no published results or deployed system yet.',
      },
      {
        id: 'cloud-computing-4',
        text: 'His interest in cloud computing comes partly from working with production AI applications and the infrastructure needed to support them.\n\nHe is now exploring predictive resource adaptation for cloud-assisted XR, focusing on how workload forecasts could help cloud systems scale resources before demand affects performance. The work is at an early research stage.',
      },
      {
        id: 'cloud-computing-5',
        text: 'Predictive resource adaptation for cloud-assisted XR is the cloud research topic Zaid is beginning to investigate.\n\nIt asks a practical question: can a cloud system anticipate changes in workload and allocate computing resources early enough to maintain a good user experience? The proposed work involves workload prediction and predictive autoscaling. It has not yet produced a completed implementation or experimental results.',
      },
    ],
  },
];
