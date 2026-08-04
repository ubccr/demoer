import { describe, it, expect } from "vitest"
import { render } from "@testing-library/react"
import { MarkdownView } from "./MarkdownView"

function img(markdown: string): HTMLImageElement | null {
  const { container } = render(<MarkdownView slug="hpc-toolset">{markdown}</MarkdownView>)
  return container.querySelector("img")
}

describe("MarkdownView", () => {
  // Tutorial images used to resolve against the reader's URL — ![](x.png) on
  // /tutorials/<slug> asked for /tutorials/x.png, which nothing serves.
  it("points a relative image at the tutorial's asset route", () => {
    expect(img("![d](containers_images.PNG)")).toHaveAttribute(
      "src",
      "/api/content/hpc-toolset/assets/containers_images.PNG",
    )
  })

  it("strips a ./ prefix, since assets are stored by bare name", () => {
    expect(img("![d](./HPC-Toolset-sm.png)")).toHaveAttribute(
      "src",
      "/api/content/hpc-toolset/assets/HPC-Toolset-sm.png",
    )
  })

  it("leaves absolute paths and remote URLs alone", () => {
    expect(img("![d](/static/x.png)")).toHaveAttribute("src", "/static/x.png")
    expect(img("![d](https://example.com/x.png)")).toHaveAttribute(
      "src",
      "https://example.com/x.png",
    )
  })

  it("never rewrites a dangerous scheme into an app-origin URL", () => {
    // react-markdown's urlTransform drops these; the rewrite must not resurrect
    // them by treating a rejected src as a relative asset name.
    for (const src of ["javascript:alert(1)", "data:image/png;base64,iVBORw0KGgo="]) {
      const el = img(`![d](${src})`)
      expect(el?.getAttribute("src") ?? "").toBe("")
    }
  })

  it("renders raw HTML as inert text", () => {
    // rehype-raw is deliberately absent. If it is ever added without
    // rehype-sanitize, this test fails and says why.
    const { container } = render(
      <MarkdownView slug="demo">{`<img src=x onerror=alert(1)>`}</MarkdownView>,
    )
    expect(container.querySelector("img")).toBeNull()
    expect(container.textContent).toContain("<img src=x onerror=alert(1)>")
  })

  it("renders GitHub alert blocks", () => {
    const { container } = render(
      <MarkdownView slug="demo">{"> [!NOTE]\n> Pay attention."}</MarkdownView>,
    )
    expect(container.querySelector(".markdown-alert")).toBeInTheDocument()
  })

  it("renders fenced code with a copy button", () => {
    const { getByRole } = render(
      <MarkdownView slug="demo">{"```sh\necho hi\n```"}</MarkdownView>,
    )
    expect(getByRole("button", { name: "Copy code" })).toBeInTheDocument()
  })
})
