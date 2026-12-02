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
  const [undoable, setUndoable] = useState<InboxItem | null>(null); // the line just ignored in the sheet
  const items = inbox.data ?? [];
  const safe = items.filter((i) => i.suggestedCategoryId && !i.suggestedMatch).length;
  const lookAlikes = items.filter((i) => i.suggestedMatch).length;
  const bare = items.filter((i) => !i.suggestedCategoryId && !i.suggestedMatch).length;
  const left = items.filter((i) => !decided.current.has(i.id)).length;

  function close() {
    setSelected(null);
    setNotice("");
    setUndoable(null);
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
    return [...items.slice(at + 1), ...items.slice(0, Math.max(at, 0))].filter((i) => !decided.current.has(i.id));
  }

  /** After a decision: the next pending line, or close after the last one. An ignored line can be undone. */
  function next(message: string, ignored = false) {
    if (!selected) return;
    decided.current.add(selected.id);
    const rest = after(selected);
    if (rest.length === 0) {
      close();
      if (ignored) toast(message, { action: undoAction([selected.id]) });
      else toast(message);
      return;
    }
    setUndoable(ignored ? selected : null);
    setSelected(rest[0]);
    setNotice(`${message}.`);
  }

  /** Moves on without deciding: the line stays in the inbox. */
  function skip() {
    if (!selected) return;
    const rest = after(selected);
    if (rest.length === 0) return close();
    setUndoable(null);
    setSelected(rest[0]);
    setNotice("Linha pulada.");
  }

  /** Undo in the sheet: the ignored line comes back and is shown again. */
  async function undo() {
    if (!undoable) return;
    const line = undoable;
    if (!(await run(() => restore([line.id])))) return;
    setUndoable(null);
    setSelected(line);
    setNotice("Linha de volta.");
  }

  async function ignoreBare() {
    await run(async () => {
      const { ignored } = await api.post<{ ignored: number[] }>(`/wallets/${wallet.id}/inbox/ignore-unsuggested`);
      toast(`${ignored.length} ${ignored.length === 1 ? "linha ignorada" : "linhas ignoradas"}`, { action: undoAction(ignored) });
    });
  }

  return (
    <>
      <PageBar />
      <h1 className="page-title">Caixa de entrada</h1>
      <p className="muted lead">Linhas dos extratos importados. Toque numa linha para criar o lançamento, ligar a um que você já fez, ou ignorar.</p>
      {items.length > 0 && (
        <p className="meta">
          {items.length === 1 ? "1 linha para revisar" : `${items.length} linhas para revisar`}
          {lookAlikes > 0 && `, ${lookAlikes} ${lookAlikes === 1 ? "parecida" : "parecidas"} com lançamentos que você já fez`}
          {safe > 0 && `, ${safe} com categoria sugerida`}
          {bare > 0 && `, ${bare} sem sugestão`}
        </p>
      )}
      {canEdit && lookAlikes > 0 && (
        <ConfirmButton className="btn" disabled={busy} label={`Ligar ${lookAlikes} ${lookAlikes === 1 ? "parecida" : "parecidas"}`}
          confirmLabel={`Confirmar: ligar ${lookAlikes} ${lookAlikes === 1 ? "linha" : "linhas"} ao que você já lançou`}
          onConfirm={() => void run(() => api.post(`/wallets/${wallet.id}/inbox/match-suggested`), "Parecidas ligadas")} />
      )}
      {canEdit && safe > 0 && (
        <ConfirmButton className="btn" disabled={busy} label={`Aceitar ${safe} ${safe === 1 ? "sugerida" : "sugeridas"}`}
          confirmLabel={`Confirmar: criar ${safe} ${safe === 1 ? "lançamento" : "lançamentos"}`}
          onConfirm={() => void run(() => api.post(`/wallets/${wallet.id}/inbox/accept-suggested`), "Sugestões aceitas")} />
      )}
      {canEdit && bare > 0 && (
        <ConfirmButton className="btn ghost" disabled={busy} label={`Ignorar ${bare} sem sugestão`}
          confirmLabel={`Confirmar: ignorar ${bare} ${bare === 1 ? "linha" : "linhas"}`}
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
      <InboxSheet item={selected} notice={notice} left={left} onDone={next} onSkip={skip} onUndo={undoable ? () => void undo() : undefined} onClose={close} />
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
