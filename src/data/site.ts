export const selfName = "Zaid Rehman";

export const site = {
  name: selfName,
  title: "Zaid Rehman",
  description:
    "Zaid Rehman is a Computer Science graduate of BRAC University, a Research Assistant at CUET, and an AI Engineer working on medical image analysis, efficient AI systems, and distributed computing.",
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
  cvViewPath: "/cv",
  cvFilename: "Zaid_Rehman_CV.pdf",
  /**
   * Homepage introduction. One short paragraph.
   */
  introParagraphs: [
    "I'm a Computer Science graduate and Research Assistant interested in developing intelligent, efficient, and reliable computing systems. My research interests span medical image analysis, machine learning, distributed systems, and cloud computing.",
  ],
  biography: [
    "I completed my Bachelor of Science in Computer Science at BRAC University in 2025. My undergraduate thesis, supervised by Dr. Jannatun Noor Mukta, focused on gastrointestinal polyp segmentation and led to CAM-PoEm, a research paper published in Array.",
    "I currently work as a Research Assistant at Chittagong University of Engineering and Technology under the supervision of Prof. Dr. Mohammad Shamsul Arefin. Our project examines skill gaps and career readiness in undergraduate computing education, with a manuscript currently under review.",
    "Alongside my academic work, I am an AI Engineer, developing language-model systems for operational risk. This experience has shaped my interest in efficient and reliable AI systems, particularly the distributed and cloud infrastructure needed to support them at scale.",
  ],
  /**
   * Academic mentors shown in the About section.
   * Names must match the href exactly. Do not invent supervisors or affiliations.
   */
  mentors: [
    {
      name: "Dr. Jannatun Noor Mukta",
      href: "https://sites.google.com/site/jannatun0abigzero/home",
      role: "Undergraduate thesis supervisor, BRAC University",
      note: "She supervised the polyp-segmentation research that led to CAM-PoEm.",
    },
    {
      name: "Prof. Dr. Mohammad Shamsul Arefin",
      href: "https://cuet.ac.bd/profile/faculty-member/prof-dr-mohammad-shamsul-arefin",
      role: "Research supervisor, CUET",
      note: "He supervises the computing-education skill-gap project for which I serve as Research Assistant.",
    },
  ],
  researchIntro:
    "Four themes organize the work I want to pursue. They describe an evolving direction. Medical image analysis is the theme with a completed paper. The others gather questions raised by that work, by current projects, and by time spent building language-model systems.",
  publicationsIntro:
    "Journal articles are listed first, then conference papers. Two manuscripts under review are kept separate and have no DOI yet.",
  projectsIntro:
    "Research projects come first. A link is shown only when a paper or a repository is public.",
  contactNote:
    "For research or professional inquiries, please email me.",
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
  { href: "/#top", label: "Home" },
  { href: "/#about", label: "About" },
  { href: "/#news", label: "News" },
  { href: "/#research", label: "Research" },
  { href: "/publications", label: "Publications" },
  { href: "/#experience", label: "Experience" },
  { href: "/#projects", label: "Projects" },
  { href: "/#cv", label: "CV" },
] as const;
