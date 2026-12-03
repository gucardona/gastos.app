import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import type { InboxItem } from "../api/types";
import { appCtx, bodyOf, mockFetch, renderApp, wallet } from "../test/fixtures";
import { Inbox } from "./Inbox";

const line = (over: Partial<InboxItem> = {}): InboxItem => ({
  id: 5, bankAccountId: 1, accountName: "Nubank", date: "2026-10-01", amountCents: -4890, description: "COMPRA MERCADO DO BAIRRO",
  status: "pending", suggestedCategoryId: null, suggestedDescription: null, suggestedMatch: null, ...over,
});

const serve = (items: InboxItem[]) => mockFetch((_u, init) => (init.method && init.method !== "GET" ? { body: {} } : { body: items }));
const writes = (f: ReturnType<typeof mockFetch>) => f.mock.calls.filter((c) => c[1]?.method && c[1].method !== "GET");

describe("Inbox", () => {
  it("points to the settings when there is nothing to review", async () => {
    serve([]);
    renderApp(<Inbox />);
    expect(await screen.findByText(/Nada para revisar/)).toBeTruthy();
    expect(screen.getByRole("link", { name: /Contas bancárias/ }).getAttribute("href")).toBe("/ajustes/bancos");
  });

  it("lists the lines in one block, with the suggested name and what the statement said", async () => {
    serve([line({ id: 1, suggestedCategoryId: 1, suggestedDescription: "Mercado" }), line({ id: 2, description: "UBER *TRIP", amountCents: -2500 })]);
    const { container } = renderApp(<Inbox />);
    expect(await screen.findByText("Mercado")).toBeTruthy();
    expect(screen.getByText(/No extrato: COMPRA MERCADO DO BAIRRO/)).toBeTruthy();
    expect(screen.getByText("UBER *TRIP")).toBeTruthy();
    expect(container.querySelectorAll(".list-group > .list-row")).toHaveLength(2);
  });

  it("tapping a line opens the decision sheet for that line", async () => {
    serve([line()]);
    const user = userEvent.setup();
    renderApp(<Inbox />);
    await user.click(await screen.findByRole("button", { name: /COMPRA MERCADO DO BAIRRO/ }));
    expect(screen.getByRole("button", { name: "Aceitar" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Ignorar" })).toBeTruthy();
  });

  it("accepts all the safe suggestions at once, not counting lines that need a decision", async () => {
    const fetch = serve([
      line({ id: 1, suggestedCategoryId: 1 }),
      line({ id: 2, suggestedCategoryId: 1, suggestedMatch: { id: 9, description: "x", date: "2026-10-01" } }),
      line({ id: 3 }),
    ]);
    const user = userEvent.setup();
    renderApp(<Inbox />);
    await user.click(await screen.findByRole("button", { name: "Aceitar 1 sugerida" }));
    expect(writes(fetch)).toHaveLength(0); // it asks first, saying how many
    await user.click(screen.getByRole("button", { name: "Confirmar: criar 1 lançamento" }));
    await waitFor(() => expect(writes(fetch)).toHaveLength(1));
    expect(writes(fetch)[0][0]).toBe("/api/wallets/1/inbox/accept-suggested");
  });

  it("with 250 lines it lists them all and counts only the safe ones", async () => {
    const many = Array.from({ length: 250 }, (_, i) => line({ id: i + 1, description: `LINHA ${i + 1}`, suggestedCategoryId: i % 5 === 0 ? 1 : null }));
    serve(many);
    const { container } = renderApp(<Inbox />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Aceitar 50 sugeridas" }));
    expect(screen.getByRole("button", { name: "Confirmar: criar 50 lançamentos" })).toBeTruthy();
    expect(container.querySelectorAll(".list-group > .list-row")).toHaveLength(250);
  });

  it("shows the error when the bulk accept fails", async () => {
    mockFetch((_u, init) => (init.method === "POST" ? { status: 500, body: { error: { code: "internal", message: "Erro interno" } } } : { body: [line({ suggestedCategoryId: 1 })] }));
    const user = userEvent.setup();
    renderApp(<Inbox />);
    await user.click(await screen.findByRole("button", { name: "Aceitar 1 sugerida" }));
    await user.click(screen.getByRole("button", { name: "Confirmar: criar 1 lançamento" }));
    expect(await screen.findByText("Erro interno")).toBeTruthy();
  });

  it("a reader can look but not decide", async () => {
    serve([line({ suggestedCategoryId: 1 })]);
    renderApp(<Inbox />, appCtx({ canEdit: false, wallet: { ...wallet, role: "reader" } }));
    expect(await screen.findByText("COMPRA MERCADO DO BAIRRO")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /COMPRA MERCADO DO BAIRRO/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /Aceitar/ })).toBeNull();
  });
});

describe("Inbox: reviewing one line after another", () => {
  const three = () => [line({ id: 1, description: "PRIMEIRA" }), line({ id: 2, description: "SEGUNDA" }), line({ id: 3, description: "TERCEIRA" })];
  const sheet = () => within(screen.getByRole("dialog"));

  it("after a decision the sheet moves to the next line of the list, says how many are left and closes after the last", async () => {
    serve(three());
    const user = userEvent.setup();
    const { toast } = renderApp(<Inbox />);
    await user.click(await screen.findByRole("button", { name: /SEGUNDA/ }));
    await user.click(sheet().getByRole("button", { name: "Ignorar" }));
    expect(await sheet().findByRole("heading", { name: "TERCEIRA" })).toBeTruthy();
    expect(sheet().getByText("Linha ignorada. Dá para desfazer.").getAttribute("role")).toBe("status");
    expect(sheet().getByText("Faltam 2 linhas")).toBeTruthy();
    expect(document.activeElement).toBe(sheet().getByRole("heading", { name: "TERCEIRA" }));
    // after the end of the list it goes on from the top, in the same order
    await user.click(sheet().getByRole("button", { name: "Ignorar" }));
    expect(await sheet().findByRole("heading", { name: "PRIMEIRA" })).toBeTruthy();
    expect(sheet().getByText("Falta 1 linha")).toBeTruthy();
    expect(toast).not.toHaveBeenCalled(); // while the sheet goes on, its own line says it
    await user.click(sheet().getByRole("button", { name: "Ignorar" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(toast).toHaveBeenCalledWith("Linha ignorada", { action: expect.objectContaining({ label: "Desfazer" }) });
  });

  it("the close button always leaves", async () => {
    serve(three());
    const user = userEvent.setup();
    renderApp(<Inbox />);
    await user.click(await screen.findByRole("button", { name: /PRIMEIRA/ }));
    await user.click(sheet().getByRole("button", { name: "Ignorar" }));
    await sheet().findByRole("heading", { name: "SEGUNDA" });
    await user.click(sheet().getByRole("button", { name: "Fechar" }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

describe("Inbox: the whole statement at once", () => {
  const match = { id: 9, description: "Mercado (digitado)", date: "2026-10-01" };
  const mixed = () => [line({ id: 1, suggestedMatch: match }), line({ id: 2, suggestedCategoryId: 1 }), line({ id: 3 }), line({ id: 4 })];
  const sheet = () => within(screen.getByRole("dialog"));

  it("says how many lines there are and what is suggested for them", async () => {
    serve(mixed());
    renderApp(<Inbox />);
    expect(await screen.findByText("4 linhas para revisar")).toBeTruthy();
    expect(screen.getByText("1 parecida com um lançamento que você já fez, 1 com categoria sugerida, 2 sem sugestão")).toBeTruthy();
  });

  it("links every look-alike after confirming", async () => {
    const fetch = serve(mixed());
    const user = userEvent.setup();
    renderApp(<Inbox />);
    await user.click(await screen.findByRole("button", { name: "Ligar 1 a lançamento já feito" }));
    expect(writes(fetch)).toHaveLength(0);
    await user.click(screen.getByRole("button", { name: "Confirmar: ligar 1 linha ao que você já lançou" }));
    await waitFor(() => expect(writes(fetch)).toHaveLength(1));
    expect(writes(fetch)[0][0]).toBe("/api/wallets/1/inbox/match-suggested");
    expect(bodyOf(fetch, fetch.mock.calls.indexOf(writes(fetch)[0]))).toEqual({ ids: [1] }); // only the lines it counted
  });

  it("ignores the lines with no suggestion after confirming, and Desfazer brings exactly those back", async () => {
    const fetch = mockFetch((url, init) =>
      init.method === "POST" ? { body: url.endsWith("ignore-unsuggested") ? { ignored: [3, 4] } : { restored: 2 } } : { body: mixed() });
    const user = userEvent.setup();
    const { toast } = renderApp(<Inbox />);
    await user.click(await screen.findByRole("button", { name: "Ignorar 2 sem sugestão" }));
    await user.click(screen.getByRole("button", { name: "Confirmar: ignorar 2 linhas sem lançamento parecido" }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith("2 linhas ignoradas", { action: expect.objectContaining({ label: "Desfazer" }) }));
    expect(bodyOf(fetch, fetch.mock.calls.indexOf(writes(fetch)[0]))).toEqual({ ids: [3, 4] });
    toast.mock.calls[0][1].action.run();
    await waitFor(() => expect(writes(fetch)).toHaveLength(2));
    expect(writes(fetch)[1][0]).toBe("/api/wallets/1/inbox/restore");
    expect(bodyOf(fetch, fetch.mock.calls.indexOf(writes(fetch)[1]))).toEqual({ ids: [3, 4] });
  });

  it("in the sheet, Pular moves on without deciding and Desfazer brings an ignored line back", async () => {
    const three = [line({ id: 1, description: "PRIMEIRA" }), line({ id: 2, description: "SEGUNDA" }), line({ id: 3, description: "TERCEIRA" })];
    const fetch = serve(three);
    const user = userEvent.setup();
    renderApp(<Inbox />);
    await user.click(await screen.findByRole("button", { name: /PRIMEIRA/ }));
    await user.click(sheet().getByRole("button", { name: "Pular" }));
    expect(await sheet().findByRole("heading", { name: "SEGUNDA" })).toBeTruthy();
    expect(writes(fetch)).toHaveLength(0);

    await user.click(sheet().getByRole("button", { name: "Ignorar" }));
    expect(await sheet().findByRole("heading", { name: "TERCEIRA" })).toBeTruthy();
    await user.click(sheet().getByRole("button", { name: "Desfazer" }));
    expect(await sheet().findByRole("heading", { name: "SEGUNDA" })).toBeTruthy();
    expect(writes(fetch)[1][0]).toBe("/api/wallets/1/inbox/restore");
    expect(bodyOf(fetch, fetch.mock.calls.indexOf(writes(fetch)[1]))).toEqual({ ids: [2] });
  });
});

describe("Inbox: the edges of reviewing", () => {
  const sheet = () => within(screen.getByRole("dialog"));

  it("skipping the only line left closes the sheet and says so", async () => {
    const fetch = serve([line({ id: 1, description: "UNICA" })]);
    const user = userEvent.setup();
    const { toast } = renderApp(<Inbox />);
    await user.click(await screen.findByRole("button", { name: /UNICA/ }));
    await user.click(sheet().getByRole("button", { name: "Pular" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(toast).toHaveBeenCalledWith("Nenhuma outra linha para revisar");
    expect(writes(fetch)).toHaveLength(0);
  });

  it("when Desfazer fails it says why, over the sheet, and stays on the line", async () => {
    mockFetch((url, init) => {
      if (init.method === "POST" && url.endsWith("/restore")) return { status: 500, body: { error: { code: "internal", message: "Erro interno" } } };
      if (init.method === "POST") return { body: {} };
      return { body: [line({ id: 1, description: "PRIMEIRA" }), line({ id: 2, description: "SEGUNDA" })] };
    });
    const user = userEvent.setup();
    const { toast } = renderApp(<Inbox />);
    await user.click(await screen.findByRole("button", { name: /PRIMEIRA/ }));
    await user.click(sheet().getByRole("button", { name: "Ignorar" }));
    await sheet().findByRole("heading", { name: "SEGUNDA" });
    await user.click(sheet().getByRole("button", { name: "Desfazer" }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith("Erro interno"));
    expect(sheet().getByRole("heading", { name: "SEGUNDA" })).toBeTruthy();
  });

  it("undo works after the list refreshed without the ignored line, and the count follows", async () => {
    const all = [line({ id: 1, description: "PRIMEIRA" }), line({ id: 2, description: "SEGUNDA" }), line({ id: 3, description: "TERCEIRA" })];
    const gone = new Set<number>();
    mockFetch((url, init) => {
      if (init.method === "POST" && url.endsWith("/ignore")) gone.add(Number(url.split("/").at(-2)));
      if (init.method === "POST" && url.endsWith("/restore")) gone.clear();
      return init.method === "POST" ? { body: {} } : { body: all.filter((i) => !gone.has(i.id)) };
    });
    const user = userEvent.setup();
    renderApp(<Inbox />);
    await user.click(await screen.findByRole("button", { name: /PRIMEIRA/ }));
    await user.click(sheet().getByRole("button", { name: "Ignorar" }));
    await sheet().findByRole("heading", { name: "SEGUNDA" });
    await waitFor(() => expect(screen.queryByRole("button", { name: /PRIMEIRA/ })).toBeNull()); // the refresh dropped it
    expect(sheet().getByText("Faltam 2 linhas")).toBeTruthy();
    await user.click(sheet().getByRole("button", { name: "Desfazer" }));
    expect(await sheet().findByRole("heading", { name: "PRIMEIRA" })).toBeTruthy();
    expect(await sheet().findByText("Faltam 3 linhas")).toBeTruthy();
  });
});
