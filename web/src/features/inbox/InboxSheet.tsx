import { useEffect, useRef, useState } from "react";
import { api } from "../../api/client";
import { useRefresh } from "../../api/queries";
import type { InboxItem, Transaction } from "../../api/types";
import { useApp } from "../../app/context";
import { useAction } from "../../hooks/useAction";
import { monthLabel, monthLong, monthOf, today } from "../../lib/dates";
import { formatBRL } from "../../lib/money";
import { ListGroup, ListRow } from "../../ui/ListGroup";
import { CategoryGrid, PickerView } from "../../ui/pickers";
import { Sheet } from "../../ui/Sheet";
import { Switch } from "../../ui/Switch";

const shortDate = (iso: string) => new Date(`${iso}T12:00:00`).toLocaleDateString("pt-BR", { day: "numeric", month: "long" });

/** "dezembro", or "dezembro de 2025" when the date is in another year than today's. */
const monthName = (iso: string) => (iso.slice(0, 4) === today().slice(0, 4) ? monthLong(iso) : monthLabel(monthOf(iso)));

/** Says where an accepted line counts: a card purchase in its invoice's month, anything else in its own month. */
export const acceptedIn = (t: Pick<Transaction, "date" | "invoiceDue">) =>
  t.invoiceDue ? `Lançado na fatura que vence em ${monthName(t.invoiceDue)}` : `Lançado em ${monthName(t.date)}`;

type Done = (message: string, ignored?: boolean) => void;

/**
 * Decide one line of an imported statement: accept it as a transaction, link it to one already typed in, skip it, or ignore it.
 * `onDone` gets what was done (and whether the line was ignored); the page then shows the next line, with `notice` saying
 * what happened and `onUndo` when it can be undone, or closes. `left` counts the lines still to decide, this one included.
 */
export function InboxSheet({ item, notice = "", left, onDone, onSkip, onUndo, onClose }: {
  item: InboxItem | null; notice?: string; left?: number; onDone: Done; onSkip?: () => void; onUndo?: () => void; onClose: () => void;
}) {
  return (
    <Sheet open={item !== null} onClose={onClose} label="Decidir linha do extrato">
      {/* outside the keyed form, so it stays mounted and is announced when the next line comes in */}
      <div className="inbox-notice">
        <p className="meta" role="status">{notice}</p>
        {onUndo && <button type="button" className="btn ghost" onClick={onUndo}>Desfazer</button>}
      </div>
      {item && <InboxForm key={item.id} item={item} left={left} advanced={notice !== ""} onDone={onDone} onSkip={onSkip} onClose={onClose} />}
    </Sheet>
  );
}

function InboxForm({ item, left, advanced, onDone, onSkip, onClose }: {
  item: InboxItem; left?: number; advanced: boolean; onDone: Done; onSkip?: () => void; onClose: () => void;
}) {
  const { wallet, categories } = useApp();
  const { run, busy, error } = useAction();
  const refresh = useRefresh();
  const kind = item.amountCents > 0 ? "income" : "expense";
  const defaultDescription = item.suggestedDescription || item.description;
  const options = categories.filter((c) => c.kind === kind && (!c.archived || c.id === item.suggestedCategoryId));

  const [categoryId, setCategoryId] = useState(item.suggestedCategoryId ?? 0);
  const [description, setDescription] = useState(defaultDescription);
  const [remember, setRemember] = useState(false);
  const [pattern, setPattern] = useState(() => item.description.toLowerCase().split(/\s+/).slice(0, 2).join(" "));
  const [problem, setProblem] = useState("");
  const [picking, setPicking] = useState(false);
  const [ruleFailed, setRuleFailed] = useState(false); // the line was accepted but the rule was refused
  const cameFromPicker = useRef(false);
  const title = useRef<HTMLHeadingElement>(null);

  // a new line after a decision: the focus goes to its title, so it is clear that this is another line
  useEffect(() => {
    if (advanced) title.current?.focus();
  }, [advanced]);

  // coming back from the category grid, focus goes to the row that opened it
  useEffect(() => {
    if (!picking && cameFromPicker.current) {
      document.getElementById("row-inbox-category")?.focus();
      cameFromPicker.current = false;
    }
  }, [picking]);

  const base = `/wallets/${wallet.id}/inbox/${item.id}`;
  const category = categories.find((c) => c.id === categoryId);
  const offerRule = !item.suggestedCategoryId && categoryId > 0;

  /** Runs the call, reports it done on success; on failure the list may be stale (someone else decided first), so refresh it anyway. */
  async function decide(call: () => Promise<unknown>, done: string, ignored = false) {
    if (await run(call)) onDone(done, ignored);
    else refresh(wallet.id);
  }

  async function accept() {
    const length = [...pattern.trim()].length;
    if (offerRule && remember && length < 2) return setProblem("Use ao menos 2 caracteres na regra.");
    if (offerRule && remember && length > 60) return setProblem("Use no máximo 60 caracteres na regra.");
    setProblem("");
    const body: { categoryId: number; description?: string } = { categoryId };
    const text = description.trim();
    if (text && text !== defaultDescription) body.description = text;
    let created: Transaction | undefined;
    if (!(await run(async () => { created = await api.post<Transaction>(`${base}/accept`, body); }))) return refresh(wallet.id); // maybe someone else decided first: the list is stale
    // the rule is a second step: if it fails the line is already a transaction, and accepting again would only give a 409
    if (offerRule && remember && !(await run(() => api.post(`/wallets/${wallet.id}/rules`, { pattern: pattern.trim(), categoryId })))) return setRuleFailed(true);
    onDone(created?.date ? acceptedIn(created) : "Lançamento criado");
  }

  if (picking) {
    return (
      <PickerView title="Categoria" onBack={() => setPicking(false)}>
        <CategoryGrid categories={options} value={categoryId || null} onPick={(id) => { setCategoryId(id); setPicking(false); }} />
      </PickerView>
    );
  }

  if (ruleFailed) {
    return (
      <div>
        <h2 className="sheet-title">Lançamento criado, mas a regra não foi salva.</h2>
        {error && <p className="error" role="alert">{error}</p>}
        <div className="actions"><button type="button" className="btn full" onClick={onClose}>Fechar</button></div>
      </div>
    );
  }

  return (
    <div>
      <div className="sheet-head">
        <h2 className="sheet-title" ref={title} tabIndex={-1}>{item.suggestedDescription || item.description}</h2>
        <button type="button" className="icon-btn" onClick={onClose} aria-label="Fechar">✕</button>
      </div>
      <p className="meta">{kind === "income" ? "+" : "−"}{formatBRL(Math.abs(item.amountCents))}, {shortDate(item.date)}, {item.accountName}</p>
      {left !== undefined && <p className="meta">{left === 1 ? "Falta 1 linha" : `Faltam ${left} linhas`}</p>}
      {item.suggestedMatch && (
        <p className="meta">Parece o lançamento que você já fez: {item.suggestedMatch.description}, {shortDate(item.suggestedMatch.date)}.</p>
      )}

      <ListGroup>
        <ListRow id="row-inbox-category" label="Categoria" value={category ? `${category.icon} ${category.name}` : "Escolha"} onClick={() => { cameFromPicker.current = true; setPicking(true); }} chevron />
        <div className="list-row">
          <label htmlFor="inbox-desc" className="lr-label">Descrição</label>
          <input id="inbox-desc" className="desc-input" value={description} onChange={(e) => setDescription(e.target.value)} />
        </div>
        {offerRule && (
          <ListRow label="Usar nas próximas importações" trailing={<Switch checked={remember} onChange={(v) => { setRemember(v); setProblem(""); }} label="Usar nas próximas importações" />} />
        )}
        {offerRule && remember && (
          <div className="list-row">
            <label htmlFor="inbox-rule" className="lr-label">Texto da regra</label>
            <input id="inbox-rule" className="desc-input" value={pattern} onChange={(e) => { setPattern(e.target.value); setProblem(""); }} />
          </div>
        )}
      </ListGroup>

      {(problem || error) && <p className="error" role="alert">{problem || error}</p>}
      <div className="actions">
        {categoryId === 0 && <p id="accept-why" className="meta">Escolha uma categoria para aceitar</p>}
        <button type="button" className="btn full" disabled={busy || categoryId === 0} aria-describedby={categoryId === 0 ? "accept-why" : undefined} onClick={() => void accept()}>Aceitar</button>
        {item.suggestedMatch && (
          <button type="button" className="btn ghost full" disabled={busy} onClick={() => void decide(() => api.post(`${base}/match`, { transactionId: item.suggestedMatch!.id }), "Ligado ao lançamento")}>É este lançamento</button>
        )}
        {onSkip && <button type="button" className="btn ghost full" disabled={busy} onClick={onSkip}>Pular</button>}
        {/* always the last button, so repeated taps on the same spot never land on it by surprise */}
        <button type="button" className="btn ghost full" disabled={busy} onClick={() => void decide(() => api.post(`${base}/ignore`), "Linha ignorada", true)}>Ignorar</button>
      </div>
    </div>
  );
}
