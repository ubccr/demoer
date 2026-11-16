import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { useState } from "react";
import { render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { SessionHealth as SessionHealthInner } from "./SessionHealth";
import * as api from "@/lib/api";
import type { SessionContainersResponse } from "@/types";

// A client per render, so one test's cached response is never served to the next.
function SessionHealth({ sessionId }: { sessionId: string }) {
  const [client] = useState(() => new QueryClient({ defaultOptions: { queries: { retry: false } } }));
  return (
    <QueryClientProvider client={client}>
      <SessionHealthInner sessionId={sessionId} />
    </QueryClientProvider>
  );
}

function mockContainers(res: SessionContainersResponse) {
  return vi.spyOn(api, "apiFetch").mockResolvedValue(res as never);
}

const running = (service: string) => ({
  service,
  state: "running",
  status: "Up 2 minutes",
});
const exited = (service: string) => ({
  service,
  state: "exited",
  status: "Exited (1) 30 seconds ago",
});

describe("SessionHealth", () => {
  beforeEach(() => vi.restoreAllMocks());
  afterEach(() => vi.useRealTimers());

  it("shows nothing until the first response arrives", () => {
    vi.spyOn(api, "apiFetch").mockImplementation(() => new Promise(() => {}));
    const { container } = render(<SessionHealth sessionId="s1" />);
    expect(container).toBeEmptyDOMElement();
  });

  it("reports healthy when every container is running", async () => {
    mockContainers({
      health: "healthy",
      containers: [running("web"), running("db")],
    });
    render(<SessionHealth sessionId="s1" />);
    expect(await screen.findByText("Healthy")).toBeInTheDocument();
  });

  /** One service dies on startup while another still has a working shell, and the terminal reports "Connected" throughout. */
  it("reports degraded, and counts the casualties, when one container is down", async () => {
    mockContainers({
      health: "degraded",
      containers: [running("web"), exited("worker")],
    });
    render(<SessionHealth sessionId="s1" />);
    expect(await screen.findByText("Degraded")).toBeInTheDocument();
    expect(
      screen.getByLabelText("Containers Degraded, 1 not running"),
    ).toBeInTheDocument();
  });

  it("reports down when nothing is running", async () => {
    mockContainers({ health: "down", containers: [exited("web")] });
    render(<SessionHealth sessionId="s1" />);
    expect(await screen.findByText("Down")).toBeInTheDocument();
  });

  // An idle session is paused on purpose. Red here would teach people to ignore the indicator on the one occasion it matters.
  it("separates a suspended session from a broken one", async () => {
    mockContainers({
      health: "suspended",
      containers: [{ service: "web", state: "paused", status: "Paused" }],
    });
    render(<SessionHealth sessionId="s1" />);
    const label = await screen.findByText("Suspended");
    expect(label).toBeInTheDocument();
    expect(screen.queryByText("Down")).not.toBeInTheDocument();
  });

  it("keeps the last known state when a poll fails", async () => {
    const spy = mockContainers({
      health: "healthy",
      containers: [running("web")],
    });
    render(<SessionHealth sessionId="s1" />);
    await screen.findByText("Healthy");
    spy.mockRejectedValue(new Error("network"));
    // Nothing blanks the indicator; a dropped request is not evidence of a dropped container.
    await waitFor(() => expect(screen.getByText("Healthy")).toBeInTheDocument());
  });

  it("polls the session's container endpoint", async () => {
    const spy = mockContainers({
      health: "healthy",
      containers: [running("web")],
    });
    render(<SessionHealth sessionId="abc" />);
    await screen.findByText("Healthy");
    expect(spy).toHaveBeenCalledWith("/sessions/abc/containers");
  });
});
