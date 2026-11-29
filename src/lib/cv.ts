import { existsSync } from "node:fs";
import { site } from "../data/site";

/** True when the CV PDF is present at build or dev-server start. */
export const cvAvailable = existsSync(`public/documents/${site.cvFilename}`);
