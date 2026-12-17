import { installNode } from "#packaging/bundled-node.ts";
import { notarizeDmg } from "./packaging/notarize-dmg.ts";

export default {
  appId: "com.rebase-git.app",
  productName: "Rebase",
  directories: {
    output: "release",
  },
  files: [
    "package.json",
    "!node_modules/**",
    {
      from: "src/apps/desktop/dist/package",
      to: ".",
      filter: ["**/*"],
    },
  ],
  beforePack: () =>
    installNode(
      "src/apps/desktop/dist/runtime",
      process.env.TARGET_ARCH ?? process.arch,
    ),
  extraResources: [
    {
      from: "src/apps/desktop/dist/runtime",
      to: "runtime",
      filter: ["**/*", "!node_modules/**"],
    },
    {
      from: "src/apps/desktop/dist/runtime/node_modules/@lydell",
      to: "runtime/node_modules/@lydell",
      filter: ["**/*"],
    },
  ],
  extraMetadata: {
    main: "main.js",
  },
  npmRebuild: false,
  artifactName: `\${productName}-\${version}-\${os}-\${arch}.\${ext}`,
  mac: {
    category: "public.app-category.developer-tools",
    icon: "src/apps/desktop/assets/icon-mac.png",
    target: ["dmg", "zip"],
    hardenedRuntime: true,
    notarize: Boolean(process.env.APPLE_TEAM_ID),
  },
  dmg: {
    sign: true,
  },
  win: {
    icon: "src/apps/desktop/assets/icon.png",
    target: ["nsis"],
  },
  linux: {
    category: "Development",
    icon: "src/apps/desktop/assets/icon.png",
    target: ["AppImage", "deb"],
  },
  publish: {
    provider: "github",
    owner: "Ion-Alexandru-Cristian-PFA",
    repo: "rebase-git",
  },
  afterAllArtifactBuild: notarizeDmg,
};
