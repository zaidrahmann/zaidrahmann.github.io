export const selfName = "Zaid Rehman";

export const site = {
  name: selfName,
  title: "Zaid Rehman",
  description:
    "Zaid Rehman is a computer science graduate of BRAC University and a research assistant at CUET, working on medical image analysis, efficient learning systems, and applied machine learning.",
  role: "Computer Science Graduate | Research Assistant",
  /**
   * Public site URL, including the protocol.
   * Used for the canonical link and Open Graph URL.
   */
  url: "https://zaidrehman.vercel.app",
  email: "zaidrehman3103@gmail.com",
  /**
   * Calendar date of birth. Month is 1–12.
   * This is the only copy of the date. Do not store an age here;
   * the assistant calculates completed years at request time.
   */
  dateOfBirth: { year: 2001, month: 3, day: 31 },
  /**
   * Portraits shown in the hero, in order.
   * Files live in public/images/portraits/. The first entry is shown on load.
   */
  portraits: [
    "/images/portraits/1st.jpg",
    "/images/portraits/2nd.jpg",
    "/images/portraits/3rd.jpg",
    "/images/portraits/4th.jpg",
    "/images/portraits/5th.jpg",
    "/images/portraits/6th.jpg",
    "/images/portraits/7th.jpg",
  ],
  cvPath: "/documents/Zaid_Rehman_CV.pdf",
  cvFilename: "Zaid_Rehman_CV.pdf",
  intro:
    "I'm a Computer Science graduate and Research Assistant interested in developing intelligent, efficient, and reliable computing systems. My research interests span medical image analysis, machine learning, distributed systems, and cloud computing.",
  biography: [
    "I am a computer science graduate of BRAC University and a research assistant at Chittagong University of Engineering and Technology. My undergraduate thesis, supervised by Dr. Jannatun Noor Mukta, developed a contour-aware state-space model for gastrointestinal polyp segmentation. That work was published as CAM-PoEm in Array.",
    "At CUET I work with Professor Dr. Mohammad Shamsul Arefin on a skill-gap framework. The study uses survey responses from university students, faculty members, and industry professionals, and the analysis includes preprocessing, statistical summaries, clustering, association rule mining, and written reporting. A manuscript from this project is under review.",
    "Alongside this research I build applications around large language models, including routing, caching, retrieval, and the cost of inference. I want to carry that concern into research on efficient and reliable learning systems, and into the distributed and cloud infrastructure those systems depend on. Medical image analysis is the part of this agenda with a finished publication. The other themes below are directions I am actively studying.",
  ],
  researchIntro:
    "Four themes organize the work I want to pursue. They describe an evolving direction. Medical image analysis is the theme with a completed paper. The others gather questions raised by that work, by current projects, and by time spent building language-model systems.",
  publicationsIntro:
    "Journal articles are listed first, then conference papers. Two manuscripts still under review are kept separate and have no DOI yet.",
  projectsIntro:
    "Research projects come first. A link is shown only when a paper or a repository is public.",
  contactNote:
    "I welcome notes about research, collaboration, and graduate supervision.",
  cvNote: "Education, research, publications, and employment, in a single PDF.",
};

export const profiles = [
  {
    label: "Google Scholar",
    href: "https://scholar.google.com/citations?user=YBU9sGoAAAAJ&hl=en",
  },
  {
    label: "ORCID",
    href: "https://orcid.org/0009-0002-1226-8162",
  },
  {
    label: "GitHub",
    href: "https://github.com/zaidrahmann",
  },
  {
    label: "LinkedIn",
    href: "https://www.linkedin.com/in/zaidrehmann/",
  },
] as const;

export const nav = [
  { href: "#top", label: "Home" },
  { href: "#about", label: "About" },
  { href: "#news", label: "News" },
  { href: "#research", label: "Research" },
  { href: "#publications", label: "Publications" },
  { href: "#experience", label: "Experience" },
  { href: "#projects", label: "Projects" },
  { href: "#cv", label: "CV" },
] as const;
