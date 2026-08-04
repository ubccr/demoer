import { describe, it, expect, beforeAll } from "vitest"
import { render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { DocsDialog, slugifyHeading } from "./DocsDialog"

// jsdom has no layout, so scrollIntoView is absent. Record the element it was
// called on — that is exactly what the deep-link assertions need to check.
let scrolledTo: Element | null = null
beforeAll(() => {
  Element.prototype.scrollIntoView = function () {
    scrolledTo = this
  }
})

function open(props: Partial<React.ComponentProps<typeof DocsDialog>> = {}) {
  scrolledTo = null
  return render(
    <DocsDialog open doc="writing-tutorials" section={null} onOpenChange={() => {}} {...props} />,
  )
}

describe("slugifyHeading", () => {
  it("makes a stable id from heading text", () => {
    expect(slugifyHeading("The compose editor")).toBe("the-compose-editor")
    expect(slugifyHeading("7. Let Docker choose host ports")).toBe("7-let-docker-choose-host-ports")
  })
})

describe("DocsDialog", () => {
  it("opens on the document it was asked for", async () => {
    open()
    // Heading from WRITING-TUTORIALS.md, not the security guide.
    expect(await screen.findByRole("heading", { name: "Writing in the browser" })).toBeInTheDocument()
  })

  // The whole point of the dialog: a lint finding cites a section number, and
  // the reader lands on the prose explaining that rule rather than at the top.
  it("scrolls to a numbered section of the security guide", async () => {
    open({ doc: "secure-tutorials", section: "7" })
    await screen.findByRole("heading", { name: /Let Docker choose host ports/ })
    await waitFor(() => expect(scrolledTo).not.toBeNull())
    expect(scrolledTo?.textContent).toContain("Let Docker choose host ports")
  })

  it("scrolls to an unnumbered heading by slug", async () => {
    open({ doc: "writing-tutorials", section: "the-compose-editor" })
    await screen.findByRole("heading", { name: "The compose editor" })
    await waitFor(() => expect(scrolledTo).not.toBeNull())
    expect(scrolledTo?.textContent).toContain("The compose editor")
  })

  it("switches documents from the switcher", async () => {
    const user = userEvent.setup()
    open()
    await screen.findByRole("heading", { name: "Writing in the browser" })
    const security = screen.getByRole("button", { name: "Security" })
    expect(security).toHaveAttribute("aria-pressed", "false")
    await user.click(security)
    expect(await screen.findByRole("heading", { name: /The trust model/ })).toBeInTheDocument()
    expect(screen.getByRole("button", { name: "Security" })).toHaveAttribute("aria-pressed", "true")
  })

  // Both guides are bundled, so a cross-reference between them should stay in
  // the app rather than opening github.com.
  it("follows a cross-document link without leaving the dialog", async () => {
    const user = userEvent.setup()
    open()
    await screen.findByRole("heading", { name: "Writing in the browser" })
    await user.click(screen.getByRole("button", { name: "Writing Secure Tutorials" }))
    expect(await screen.findByRole("heading", { name: /The trust model/ })).toBeInTheDocument()
  })

  // DESIGN.md and README.md are not bundled; a relative link to them would
  // resolve against the SPA router and 404.
  it("sends links to unbundled documents to the repository", async () => {
    open({ doc: "secure-tutorials" })
    const link = await screen.findByRole("link", { name: "DESIGN.md" })
    expect(link).toHaveAttribute("href", "https://github.com/ubccr/demoer/blob/main/DESIGN.md")
    expect(link).toHaveAttribute("target", "_blank")
  })
})
