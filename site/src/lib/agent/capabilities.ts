import { z } from "zod";
import { agentTarget, defineCapabilities, defineCapability, ok } from "vaporpress/acidcat";
import { data as published } from "../../components/packages.data.ts";

const Package = z
  .object({
    name: z.string(),
    registry: z.enum(["npm", "crates.io", "PyPI", "Go", "Pkl", "Blood"]),
    version: z.string().describe("The released version in the repository."),
    description: z.string(),
    install: z.string().describe("The command that installs the package."),
    url: z.string().describe("The page of the package on its registry."),
  })
  .meta({ id: "Package" });

const packagesList = defineCapability({
  id: "site.packages.list",
  description: "List the packages that AcidCat publishes, with their registry, their version and the command that installs them.",
  audience: [agentTarget],
  readOnly: true,
  idempotent: true,
  output: z.object({ packages: z.array(Package) }),
  run: () => ok({ packages: published.map(({ name, registry, version, description, install, url }) => ({ name, registry, version, description, install, url })) }),
});

export default defineCapabilities([packagesList]);
