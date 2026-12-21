import fs from "node:fs";
import path from "node:path";
import unkernel from "unkernel/package.json" with { type: "json" };
import { repo } from "../cli/lib/embedded";

const read = (file: string) => fs.readFileSync(path.join(repo, file), "utf8").trim();

const INTRO = `Demoer
Copyright (C) 2026 The Demoer authors

Demoer is free software: you can redistribute it and/or modify it under the terms of the GNU General Public License as published by the Free Software Foundation, either version 3 of the License, or (at your option) any later version. It comes with ABSOLUTELY NO WARRANTY. The license is at the end of this file, and the source is at https://github.com/ubccr/demoer.

A demo's guide, disk image and app are separate works under their own authors' terms.

The software below comes with Demoer, in the demoer program, in the sites it builds, or in both.

- unkernel ${unkernel.version} is the machine: the Linux kernel and BusyBox, under version 2 of the GNU General Public License, with graphics modules and a JavaScript library. The source of all of it, and how to build it, is at https://github.com/pithings/unkernel/tree/v${unkernel.version}. Its licenses are below.
- The Debian system image holds Debian's packages, each with its license in /usr/share/doc/<package>/copyright in the machine. Their source is at https://sources.debian.org/.
- The demoer program contains Bun ${Bun.version}, under the MIT license, and the libraries listed at https://github.com/oven-sh/bun/blob/bun-v${Bun.version}/LICENSE.md, which also says how to build Bun with a changed copy of the LGPL ones.`;

export async function licensesText() {
  const groups: Record<string, { paths: string[] }[]> = await Bun.$`${process.execPath} pm licenses --prod --json`.cwd(repo).json();
  // Development dependencies, but the app's stylesheet holds CSS that they generate.
  const styles = ["tailwindcss", "@tailwindcss/typography"].map((name) => path.join(repo, "node_modules", name));
  const packages = [
    ...Object.values(groups)
      .flat()
      .flatMap(({ paths }) => paths),
    ...styles,
  ].map((dir) => {
    const { name, version, license } = JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8"));
    const texts = fs.readdirSync(dir).filter((file) => /^(licen[cs]e|copying|notice|third-party)/i.test(file));
    if (!texts.length) throw new Error(`${name} has no license file to include.`);
    return { title: `${name} ${version} (${license})`, text: texts.map((file) => fs.readFileSync(path.join(dir, file), "utf8").trim()).join("\n\n") };
  });
  packages.sort((a, b) => a.title.localeCompare(b.title, "en"));

  const sections = [...packages, { title: "shadcn/ui (MIT)", text: read("src/components/ui/LICENSE") }, { title: "Demoer (GPL-3.0-or-later)", text: read("LICENSE") }];
  const rule = "=".repeat(80);
  return `${INTRO}\n${sections.map(({ title, text }) => `\n${rule}\n${title}\n${rule}\n\n${text}\n`).join("")}`;
}
