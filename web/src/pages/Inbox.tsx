import { useRef, useState } from "react";
import { Link } from "react-router";
import { api } from "../api/client";
import { useInbox, useRefresh } from "../api/queries";
import type { InboxItem } from "../api/types";
import { ConfirmButton } from "../ui/ConfirmButton";
import { InboxSheet } from "../features/inbox/InboxSheet";
import { ListGroup } from "../ui/ListGroup";
import { PageBar } from "../app/PageBar";
import { useToast } from "../ui/Toast";
import { useApp } from "../app/context";
import { errorMessage, useAction } from "../hooks/useAction";
import { formatBRL } from "../lib/money";

const shortDate = (iso: string) => new Date(`${iso}T12:00:00`).toLocaleDateString("pt-BR", { day: "numeric", month: "short" });

export function Inbox() {
  const { wallet, canEdit } = useApp();
  const inbox = useInbox(wallet.id);
  const { run, busy, error } = useAction();
  const [selected, setSelected] = useState<InboxItem | null>(null);
  const [notice, setNotice] = useState("");
  const decided = useRef(new Set<number>()); // the list refreshes after each decision, maybe not yet
  const toast = useToast();
  const refresh = useRefresh();
  const [ignoredHere, setIgnoredHere] = useState<InboxItem[]>([]); // lines ignored in the sheet, newest last: Desfazer brings them back one by one
  const items = inbox.data ?? [];
  const lookAlikes = items.filter((i) => i.suggestedMatch);
  const safe = items.filter((i) => i.suggestedCategoryId && !i.suggestedMatch).length;
  const bare = items.filter((i) => !i.suggestedCategoryId && !i.suggestedMatch);
  // the open line counts even while a refresh has not brought it back yet
  const left = items.filter((i) => !decided.current.has(i.id)).length + (selected && !items.some((i) => i.id === selected.id) ? 1 : 0);
  const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

  function close() {
    setSelected(null);
    setNotice("");
    setIgnoredHere([]);
  }

  /** Brings ignored lines back to the inbox. */
  async function restore(ids: number[]) {
    await api.post(`/wallets/${wallet.id}/inbox/restore`, { ids });
    for (const id of ids) decided.current.delete(id);
    refresh(wallet.id);
  }

  const undoAction = (ids: number[]) => ({ label: "Desfazer", run: () => void restore(ids).catch((e) => toast(errorMessage(e))) });

  /** The undecided lines after the open one, in the order of the list and going on from the top. */
  function after(current: InboxItem) {
    const at = items.findIndex((i) => i.id === current.id);
    return [...items.slice(at + 1), ...items.slice(0, Math.max(at, 0))].filter((i) => !decided.current.has(i.id) && i.id !== current.id);
  }

  /** After a decision: the next pending line, or close after the last one. An ignored line can be undone. */
  function next(message: string, ignored = false) {
    if (!selected) return;
    decided.current.add(selected.id);
    const rest = after(selected);
    if (rest.length === 0) {
      const undoIds = [...ignoredHere, ...(ignored ? [selected] : [])].map((i) => i.id);
      close();
      if (undoIds.length) toast(message, { action: undoAction(undoIds) });
      else toast(message);
      return;
    }
    if (ignored) setIgnoredHere((list) => [...list, selected]);
    setSelected(rest[0]);
    setNotice(ignored ? `${message}. Dá para desfazer.` : `${message}.`);
  }

  /** Moves on without deciding: the line stays in the inbox. */
  function skip() {
    if (!selected) return;
    const rest = after(selected);
    if (rest.length === 0) {
      close();
      toast("Nenhuma outra linha para revisar");
      return;
    }
    setSelected(rest[0]);
    setNotice("Linha pulada.");
  }

  /** Undo in the sheet: the last line ignored here comes back and is shown again. A failure is told in a toast, over the sheet. */
  async function undo() {
    const line = ignoredHere.at(-1);
    if (!line) return;
    try {
      await restore([line.id]);
    } catch (e) {
      toast(errorMessage(e));
      return;
    }
    setIgnoredHere((list) => list.slice(0, -1));
    setSelected(line);
    setNotice("Linha restaurada.");
  }

  /** The bulk calls send the lines the person saw counted, so a statement imported meanwhile is never touched. */
  const ids = (list: InboxItem[]) => ({ ids: list.map((i) => i.id) });

  async function linkLookAlikes() {
    await run(async () => {
      const { matched } = await api.post<{ matched: number }>(`/wallets/${wallet.id}/inbox/match-suggested`, ids(lookAlikes));
      toast(matched ? plural(matched, "linha ligada", "linhas ligadas") : "Nenhuma linha ligada: outra pessoa já decidiu");
    });
  }

  async function acceptSafe() {
    await run(async () => {
      const { accepted } = await api.post<{ accepted: number }>(`/wallets/${wallet.id}/inbox/accept-suggested`);
      toast(`${plural(accepted, "lançamento criado", "lançamentos criados")}. Compras no cartão entram no mês da fatura.`);
    });
  }

  async function ignoreBare() {
    await run(async () => {
      const { ignored } = await api.post<{ ignored: number[] }>(`/wallets/${wallet.id}/inbox/ignore-unsuggested`, ids(bare));
      if (ignored.length) toast(plural(ignored.length, "linha ignorada", "linhas ignoradas"), { action: undoAction(ignored) });
      else toast("Nenhuma linha ignorada: outra pessoa já decidiu");
    });
  }

  return (
    <>
      <PageBar />
      <h1 className="page-title">Caixa de entrada</h1>
      <p className="muted lead">Linhas dos extratos importados. Toque numa linha para criar o lançamento, ligar a um que você já fez, pular ou ignorar.</p>
      {items.length > 0 && (
        <>
          <p className="lead">{plural(items.length, "linha para revisar", "linhas para revisar")}</p>
          <p className="meta">
            {[
              lookAlikes.length > 0 && plural(lookAlikes.length, "parecida com um lançamento que você já fez", "parecidas com lançamentos que você já fez"),
              safe > 0 && `${safe} com categoria sugerida`,
              bare.length > 0 && `${bare.length} sem sugestão`,
            ].filter(Boolean).join(", ")}
          </p>
        </>
      )}
      {canEdit && lookAlikes.length > 0 && (
        <ConfirmButton className="btn" disabled={busy} label={`Ligar ${plural(lookAlikes.length, "a lançamento já feito", "a lançamentos já feitos")}`}
          confirmLabel={`Confirmar: ligar ${plural(lookAlikes.length, "linha", "linhas")} ao que você já lançou`}
          onConfirm={() => void linkLookAlikes()} />
      )}
      {canEdit && safe > 0 && (
        <ConfirmButton className="btn" disabled={busy} label={`Aceitar ${safe} ${safe === 1 ? "sugerida" : "sugeridas"}`}
          confirmLabel={`Confirmar: criar ${safe} ${safe === 1 ? "lançamento" : "lançamentos"}`}
          onConfirm={() => void acceptSafe()} />
      )}
      {canEdit && bare.length > 0 && (
        <ConfirmButton className="btn ghost" disabled={busy} label={`Ignorar ${bare.length} sem sugestão`}
          confirmLabel={`Confirmar: ignorar ${plural(bare.length, "linha sem lançamento parecido", "linhas sem lançamento parecido")}`}
          onConfirm={() => void ignoreBare()} />
      )}
      {error && <p className="error" role="alert">{error}</p>}
      {inbox.error ? (
        <div className="empty"><p>Não foi possível carregar a caixa de entrada.</p><button type="button" className="btn" onClick={() => void inbox.refetch()}>Tentar de novo</button></div>
      ) : !inbox.data ? (
        <><div className="skeleton" /><div className="skeleton" style={{ width: "40%" }} /></>
      ) : inbox.data.length === 0 ? (
        <div className="empty">
          <p>Nada para revisar. Importe um extrato OFX ou CSV em <Link to="/ajustes/bancos">Ajustes, Contas bancárias</Link>.</p>
        </div>
      ) : (
        <ListGroup className="inbox-list">
          {inbox.data.map((i) => <Line key={i.id} item={i} onOpen={canEdit ? () => setSelected(i) : undefined} />)}
        </ListGroup>
      )}
      <InboxSheet item={selected} notice={notice} left={left} onDone={next} onSkip={skip} onUndo={ignoredHere.length ? () => void undo() : undefined} onClose={close} />
    </>
  );
}

function Line({ item, onOpen }: { item: InboxItem; onOpen?: () => void }) {
  const income = item.amountCents > 0;
  const content = (
    <>
      <span className="lr-icon" aria-hidden="true">{income ? "＋" : "−"}</span>
      <span className="lr-label">
        <span className="desc">{item.suggestedDescription || item.description}</span>
        <span className="meta">{shortDate(item.date)}, {item.accountName}</span>
        {item.suggestedDescription && <span className="meta">No extrato: {item.description}</span>}
        {item.suggestedMatch && <span className="meta">Parece o lançamento que você já fez: {item.suggestedMatch.description}, {shortDate(item.suggestedMatch.date)}.</span>}
      </span>
      <span className={`val num ${income ? "in" : ""}`}>{income ? "+" : "−"}{formatBRL(Math.abs(item.amountCents))}</span>
    </>
  );
  if (!onOpen) return <div className="list-row">{content}</div>;
  return <button type="button" className="list-row" onClick={onOpen}>{content}</button>;
}
