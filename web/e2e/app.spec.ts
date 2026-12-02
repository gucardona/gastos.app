import { expect, test, type Browser, type Locator, type Page } from "@playwright/test";

// Each test creates new users: unique emails avoid depending on execution order.
const unique = (name: string) => `${name.toLowerCase()}.${Date.now()}.${Math.floor(Math.random() * 1e6)}@example.com`;
const password = "senha-de-teste-123";
// Sign-up is rate limited per IP (10 per 15 minutes) and every test here signs up, so each browser context
// gets its own address; the server trusts X-Forwarded-For from loopback.
const fakeIP = () => ({ "X-Forwarded-For": `10.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}.${1 + Math.floor(Math.random() * 250)}` });
test.beforeEach(async ({ context }) => context.setExtraHTTPHeaders(fakeIP()));

const inviteCode = "e2e-invite-code"; // same value as GASTOS_INVITE_CODE in playwright.config.ts

async function signUp(page: Page, name: string, email = unique(name), code = inviteCode) {
  await page.goto("/");
  await expect(page).toHaveURL(/\/login$/); // without a session, it lands on the login
  // the toggle only shows once the server has said how sign-up works, so the field decision below is stable
  await page.getByRole("button", { name: "Criar uma conta" }).click();
  await page.getByLabel("Como você gostaria de ser chamado?").fill(name);
  await page.getByLabel("E-mail").fill(email);
  await page.getByLabel("Senha", { exact: true }).fill(password);
  await page.getByLabel("Repita a senha").fill(password);
  // the very first account of a fresh database needs no code; every later one does
  const codeField = page.getByLabel("Código de convite");
  if (await codeField.count()) await codeField.fill(code);
  await page.getByRole("button", { name: "Criar conta" }).click();
  return email;
}

/** signUp, then waits for the overview. */
async function signUpAndEnter(page: Page, name: string) {
  const email = await signUp(page, name);
  await expect(page.getByText("Saldo do mês")).toBeVisible();
  return email;
}

/** Opens the Categoria row of the quick-add sheet and taps a category; the picker closes by itself. */
async function pickCategory(sheet: Locator, name: string) {
  await sheet.getByRole("button", { name: /^Categoria/ }).click();
  await sheet.getByRole("button", { name: new RegExp(name) }).click();
}

async function addExpense(page: Page, amount: string, description: string, category = "Mercado") {
  await page.getByRole("button", { name: "Novo lançamento" }).first().click();
  const sheet = page.getByRole("dialog");
  await sheet.getByRole("textbox", { name: "Valor" }).fill(amount);
  await sheet.getByLabel("Descrição").fill(description);
  await pickCategory(sheet, category);
  await sheet.getByRole("button", { name: "Salvar", exact: true }).click();
  await expect(sheet).toBeHidden();
}

test("sign up, add, edit and delete a transaction", async ({ page }) => {
  await signUpAndEnter(page, "Ana");
  await expect(page.getByText(/Nada lançado em Pessoal/)).toBeVisible();

  await addExpense(page, "48,90", "Mercado do bairro");
  await expect(page.getByText("−R$ 48,90").first()).toBeVisible();
  await expect(page.getByText("Mercado do bairro")).toBeVisible();
  await expect(page.getByText("Saiu").locator("..")).toContainText("48,90");

  // edit from the transactions list
  await page.getByRole("link", { name: /Lançamentos/ }).first().click();
  await page.getByRole("button", { name: /Mercado do bairro/ }).click();
  await page.getByRole("textbox", { name: "Valor" }).fill("50,00");
  await page.getByRole("button", { name: "Salvar", exact: true }).click();
  await expect(page.getByText("−R$ 50,00").first()).toBeVisible();

  // delete, with confirmation
  await page.getByRole("button", { name: /Mercado do bairro/ }).click();
  await page.getByRole("button", { name: "Excluir lançamento" }).click();
  await page.getByRole("button", { name: "Confirmar exclusão" }).click();
  await expect(page.getByText("Nenhum lançamento neste mês.")).toBeVisible();

  // the toast offers to undo it: the same transaction comes back
  const toast = page.getByRole("status").filter({ hasText: "Lançamento excluído" });
  await expect(toast).toBeVisible();
  await toast.getByRole("button", { name: "Desfazer" }).click();
  await expect(page.getByRole("button", { name: /Mercado do bairro/ })).toBeVisible();
  await expect(page.getByText("−R$ 50,00").first()).toBeVisible();
});

test("session: sign out and back in, with a wrong password rejected", async ({ page }) => {
  const email = await signUpAndEnter(page, "Caio");
  await page.getByRole("link", { name: "Ajustes" }).first().click();
  await page.getByRole("button", { name: "Sair" }).click();
  await expect(page).toHaveURL(/\/login$/);

  await page.getByLabel("E-mail").fill(email);
  await page.getByLabel("Senha", { exact: true }).fill("errada-errada");
  await page.getByRole("button", { name: "Entrar" }).click();
  await expect(page.getByText("E-mail ou senha incorretos")).toBeVisible();

  await page.getByLabel("Senha", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Entrar" }).click();
  await expect(page.getByText("Saldo do mês")).toBeVisible();
});

// Two people, each in their own browser, on Ana's wallet with splitting enabled.
async function pairUp(browser: Browser) {
  const ana = await newPage(browser);
  const bia = await newPage(browser);
  await signUpAndEnter(ana, "Ana");
  const biaEmail = await signUpAndEnter(bia, "Bia");

  // Ana invites Bia as an editor and enables splitting, through her own session's API
  const me = await (await ana.request.get("/api/me")).json();
  const walletId = me.wallets[0].id;
  const invite = await ana.request.post(`/api/wallets/${walletId}/members`, { data: { email: biaEmail, role: "editor" } });
  expect(invite.status()).toBe(201);
  await ana.request.patch(`/api/wallets/${walletId}`, { data: { splittingEnabled: true } });

  // Bia reloads, sees Ana's wallet in the selector and starts using it
  await bia.reload();
  const biaWallets = await (await bia.request.get("/api/me")).json();
  const shared = biaWallets.wallets.find((w: { ownerName: string }) => w.ownerName.startsWith("Ana"));
  await bia.locator("button[aria-label^=Carteira]:visible").click(); // the other layout's switcher is in the DOM but hidden
  await bia.getByRole("dialog").getByRole("button", { name: new RegExp(`, de ${shared.ownerName.split(" ")[0]}`) }).click();
  await ana.reload();
  await expect(ana.locator("small:visible", { hasText: /com Bia/ })).toHaveCount(1); // the wallet label also exists, hidden, in the other layout
  return { ana, bia };
}

test("real time: one person's expense shows up for the other without reloading", async ({ browser }) => {
  const { ana, bia } = await pairUp(browser);
  await addExpense(bia, "380,00", "Jantar no Ida", "Mercado");

  // Ana does not reload: SSE updates the screen
  await expect(ana.getByText("Jantar no Ida")).toBeVisible({ timeout: 10_000 });
  await expect(ana.getByText("Acerto entre vocês")).toBeVisible();
  await expect(ana.getByText(/Você deve esse valor para Bia/)).toBeVisible();
});

test("real time: two tabs of the same person stay in sync without reloading", async ({ page }) => {
  await signUpAndEnter(page, "Olga");
  const other = await page.context().newPage(); // same session, a second tab
  await other.goto("/");
  await expect(other.getByText("Saldo do mês")).toBeVisible();
  const switcher = other.locator("button[aria-label^=Carteira]:visible"); // only a button with more than one wallet; the other layout's copy is hidden

  // a wallet created in one tab shows up in the other's switcher
  await page.goto("/ajustes/carteira");
  await page.getByRole("button", { name: "Nova carteira" }).click();
  await page.getByLabel("Nome da nova carteira").fill("Viagem");
  await page.getByRole("button", { name: "Criar carteira" }).click();
  await expect(page.getByRole("dialog")).toBeHidden();
  await expect(switcher).toHaveCount(1);

  // an expense added in one tab shows up in the other's list
  await switcher.click();
  await other.getByRole("dialog").getByRole("button", { name: "Viagem" }).click();
  await page.goto("/"); // this tab already switched to the new wallet when creating it
  await addExpense(page, "120,00", "Passagem de ônibus");
  await expect(other.getByText("Passagem de ônibus")).toBeVisible();

  // deleting the wallet the other tab is looking at moves that tab to another one
  await page.goto("/ajustes/carteira");
  await page.getByRole("button", { name: "Excluir esta carteira" }).click();
  await page.getByRole("button", { name: "Confirmar exclusão" }).click();
  await expect(other.getByText(/Nada lançado em Pessoal/)).toBeVisible();
  await expect(switcher).toHaveCount(0); // back to a single wallet: nothing to switch to
  await expect(other.getByText(/Não foi possível carregar/)).toHaveCount(0);
});

test("splitting: balance, suggested settlement and history", async ({ browser }) => {
  const { ana, bia } = await pairUp(browser);
  await addExpense(bia, "380,00", "Jantar no Ida", "Mercado");

  await ana.getByRole("link", { name: /Divisão/ }).first().click();
  await expect(ana.getByText("Saldo entre vocês")).toBeVisible();
  await expect(ana.getByText(/Você deve R\$\s*190,00 para Bia\./)).toBeVisible();
  await expect(ana.getByText(/−R\$\s*190,00/).first()).toBeVisible();

  // Ana settles up: the sheet opens with the suggestion to check, and only its button records it
  await ana.getByRole("button", { name: "Registrar acerto" }).click();
  const check = ana.getByRole("dialog");
  await expect(check.getByLabel("Valor do acerto")).toHaveValue("190,00");
  await expect(check.getByRole("button", { name: /^Quem pagou/ })).toContainText("Ana (você)");
  await expect(check.getByRole("button", { name: /^Quem recebeu/ })).toContainText("Bia");
  await check.getByRole("button", { name: "Registrar", exact: true }).click();
  await expect(check).toBeHidden();
  // the balance goes to zero and the settlement enters the history
  await expect(ana.getByText("Vocês estão quites.")).toBeVisible();
  await expect(ana.getByText(/Você pagou Bia/)).toBeVisible();

  // Bia sees the same, without reloading
  await bia.getByRole("link", { name: /Divisão/ }).first().click();
  await expect(bia.getByText("Vocês estão quites.")).toBeVisible();
  await expect(bia.getByText(/Ana pagou a você/)).toBeVisible();

  // deleting the settlement brings the balance back
  await ana.getByRole("button", { name: /Você pagou Bia/ }).click();
  await ana.getByRole("dialog").getByRole("button", { name: "Excluir acerto" }).click();
  await ana.getByRole("dialog").getByRole("button", { name: "Confirmar exclusão" }).click();
  await expect(ana.getByText(/Você deve R\$\s*190,00 para Bia\./)).toBeVisible();

  // registering another one by hand, from the sheet
  await ana.getByRole("button", { name: "Registrar outro acerto" }).click();
  const sheet = ana.getByRole("dialog");
  await sheet.getByLabel("Valor do acerto").fill("20,00");
  await sheet.getByLabel("Observação do acerto").fill("Pix de teste");
  await sheet.getByRole("button", { name: "Registrar", exact: true }).click();
  await expect(sheet).toBeHidden();
  await expect(ana.getByText(/Pix de teste/)).toBeVisible();
});

test("default share per person drives the split of a new expense", async ({ browser }) => {
  const { ana } = await pairUp(browser);
  await ana.goto("/ajustes/pessoas");
  for (const [row, pct] of [[/Bia/, "40"], [/Ana.*você/, "60"]] as const) {
    await ana.getByRole("button", { name: row }).click();
    const sheet = ana.getByRole("dialog");
    await sheet.getByLabel(/^Parte padrão de/).fill(pct);
    await sheet.getByRole("button", { name: "Salvar", exact: true }).click();
    await expect(sheet.getByRole("button", { name: "Salvar", exact: true })).toBeHidden();
    await sheet.getByRole("button", { name: "Fechar" }).click();
    await expect(sheet).toBeHidden();
  }

  await ana.getByRole("link", { name: "Visão" }).first().click();
  await addExpense(ana, "100,00", "Aluguel do mês"); // the split is not touched
  await ana.getByRole("link", { name: /Divisão/ }).first().click();
  await expect(ana.getByText(/Bia deve R\$\s*40,00 a você\./)).toBeVisible();
});

test("a recurring expense keeps its own percentages, editable in Recorrentes", async ({ browser }) => {
  const { ana } = await pairUp(browser);
  await ana.getByRole("button", { name: "Novo lançamento" }).first().click();
  const sheet = ana.getByRole("dialog");
  await sheet.getByRole("textbox", { name: "Valor" }).fill("200,00");
  await sheet.getByLabel("Descrição").fill("Financiamento");
  await pickCategory(sheet, "Mercado");
  await sheet.getByRole("button", { name: "Ajustar" }).click();
  await sheet.getByLabel("Porcentagem de Ana").fill("70");
  await sheet.getByLabel("Porcentagem de Bia").fill("30");
  await sheet.getByRole("switch", { name: "Repetir todo mês" }).click();
  await sheet.getByRole("button", { name: "Salvar", exact: true }).click();
  await expect(sheet).toBeHidden();

  await ana.getByRole("link", { name: /Lançamentos/ }).first().click();
  const repeating = ana.locator("section", { has: ana.getByRole("heading", { name: "Repetem todo mês" }) });
  await repeating.getByRole("button", { name: /Financiamento/ }).click();
  const edit = ana.getByRole("dialog");
  await expect(edit.getByText("Divisão personalizada")).toBeVisible();
  await expect(edit.getByLabel("Porcentagem de Ana")).toHaveValue("70");
  await expect(edit.getByLabel("Porcentagem de Bia")).toHaveValue("30");
  await edit.getByLabel("Porcentagem de Ana").fill("50");
  await edit.getByLabel("Porcentagem de Bia").fill("50");
  await edit.getByRole("button", { name: "Salvar", exact: true }).click();
  await expect(edit).toBeHidden();

  const me = await (await ana.request.get("/api/me")).json();
  const list = await (await ana.request.get(`/api/wallets/${me.wallets[0].id}/recurrences`)).json();
  expect(list[0].splits.map((x: { shareBp: number }) => x.shareBp)).toEqual([5000, 5000]);
});

test("sign-in works from the keyboard alone", async ({ page }) => {
  const email = await signUpAndEnter(page, "Kleber");
  await page.getByRole("link", { name: "Ajustes" }).first().click();
  await page.getByRole("button", { name: "Sair" }).click();
  await expect(page).toHaveURL(/\/login$/);
  await page.getByLabel("E-mail").fill(email);
  await page.getByLabel("Senha").fill(password);
  await page.keyboard.press("Enter");
  await expect(page.getByText("Saldo do mês")).toBeVisible();
});

// browser.newContext() does not inherit the project's device settings, so pass them along (otherwise the mobile project would run these on a desktop viewport)
async function newPage(browser: Browser) {
  const context = await browser.newContext({ ...test.info().project.use, extraHTTPHeaders: fakeIP() });
  return context.newPage();
}

test("settings and recurring: category, overspent budget and paused recurrence", async ({ page }) => {
  await signUpAndEnter(page, "Dani");

  // new category
  await page.getByRole("link", { name: "Ajustes" }).first().click();
  await page.getByRole("link", { name: "Categorias" }).click();
  await page.getByRole("button", { name: "Nova categoria" }).click();
  const category = page.getByRole("dialog");
  await category.getByLabel("Nome da categoria").fill("Pets");
  await category.getByRole("button", { name: "Outros" }).click();
  await category.getByRole("button", { name: "🐶" }).click();
  await category.getByRole("button", { name: "Cor #D4568B" }).click();
  await category.getByRole("button", { name: "Criar categoria" }).click();
  await expect(category).toBeHidden();
  await expect(page.getByRole("button", { name: /Pets/ })).toBeVisible();

  // a R$ 100,00 budget on Restaurante
  await page.goto("/ajustes/orcamentos");
  await page.getByRole("button", { name: /Restaurante/ }).click();
  await page.getByRole("dialog").getByLabel("Limite mensal de Restaurante").fill("100,00");
  await page.getByRole("dialog").getByRole("button", { name: "Definir" }).click();
  await expect(page.getByRole("dialog")).toBeHidden();
  await expect(page.getByRole("button", { name: /Restaurante/ })).toContainText("100,00");

  // a R$ 130,00 expense overspends the budget on the overview
  await page.getByRole("link", { name: /Visão/ }).first().click();
  await addExpense(page, "130,00", "Jantar", "Restaurante");
  await expect(page.getByText("R$ 30,00 acima do orçamento")).toBeVisible();

  // a recurrence created from quick add and paused in Recorrentes
  await page.getByRole("button", { name: "Novo lançamento" }).first().click();
  const sheet = page.getByRole("dialog");
  await sheet.getByRole("textbox", { name: "Valor" }).fill("55,90");
  await sheet.getByLabel("Descrição").fill("Netflix");
  await pickCategory(sheet, "Lazer");
  await sheet.getByRole("switch", { name: "Repetir todo mês" }).click();
  await sheet.getByRole("button", { name: "Salvar", exact: true }).click();
  await expect(sheet).toBeHidden();

  await page.getByRole("link", { name: /Lançamentos/ }).first().click();
  await expect(page.getByRole("heading", { name: "Repetem todo mês" })).toBeVisible();
  const repeating = page.locator("section", { has: page.getByRole("heading", { name: "Repetem todo mês" }) });
  await expect(repeating.getByText("Netflix")).toBeVisible();
  await expect(repeating.getByText(/Todo dia \d+, próxima em/)).toBeVisible();
  await page.getByRole("switch", { name: "Pausar Netflix" }).click();
  await expect(repeating.getByText(/pausada/)).toBeVisible();

  // tapping the row edits it in a sheet
  await repeating.getByRole("button", { name: /Netflix/ }).click();
  await page.getByRole("dialog").getByLabel("Valor").fill("60,00");
  await page.getByRole("dialog").getByRole("button", { name: "Salvar", exact: true }).click();
  await expect(page.getByRole("dialog")).toBeHidden();
  await expect(repeating.getByText(/−R\$\s*60,00/)).toBeVisible();
});

test("layout follows the viewport: bottom nav on a phone, sidebar on a desktop", async ({ page, isMobile }) => {
  await signUpAndEnter(page, "Lia");
  const bottomNav = page.locator("nav.tabbar");
  const sidebar = page.locator("aside.sidebar");
  if (isMobile) {
    await expect(bottomNav).toBeVisible();
    await expect(sidebar).toBeHidden();
  } else {
    await expect(sidebar).toBeVisible();
    await expect(bottomNav).toBeHidden();
  }
});

test("invite code: a wrong code is refused, the right one creates the account", async ({ page }) => {
  await signUpAndEnter(page, "Dona"); // makes sure an account exists, so the next sign-ups need the code
  await page.getByRole("link", { name: "Ajustes" }).first().click();
  await page.getByRole("button", { name: "Sair" }).click();
  await expect(page).toHaveURL(/\/login$/);

  await signUp(page, "Intruso", unique("Intruso"), "not-the-right-code");
  await expect(page.getByText("O cadastro está fechado. Peça um convite.")).toBeVisible();
  await expect(page.getByText("Saldo do mês")).toBeHidden();

  // same form, now with the right code
  await page.getByLabel("Código de convite").fill(inviteCode);
  await page.getByRole("button", { name: "Criar conta" }).click();
  await expect(page.getByText("Saldo do mês")).toBeVisible();
});

test("import an OFX statement, accept a line and ignore another", async ({ page }) => {
  await signUpAndEnter(page, "Dora");
  const d = new Date();
  const day = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, "0")}${String(d.getDate()).padStart(2, "0")}`;
  const ofx = `OFXHEADER:100\n\n<OFX><BANKTRANLIST>
<STMTTRN><TRNTYPE>X<DTPOSTED>${day}<TRNAMT>-48.90<FITID>A1<MEMO>COMPRA MERCADO DO BAIRRO</STMTTRN>
<STMTTRN><TRNTYPE>X<DTPOSTED>${day}<TRNAMT>-9.50<FITID>A2<MEMO>TARIFA BANCARIA</STMTTRN>
</BANKTRANLIST></OFX>`;

  await page.getByRole("link", { name: "Ajustes" }).first().click();
  await page.getByRole("link", { name: "Contas bancárias" }).click();
  await page.getByRole("button", { name: "Nova conta bancária" }).click();
  await page.getByLabel("Nome da conta bancária").fill("Conta corrente");
  await page.getByRole("button", { name: "Criar", exact: true }).click();
  await expect(page.getByRole("dialog")).toBeHidden();
  await page.getByRole("button", { name: /Conta corrente/ }).click();
  await page.getByLabel("Arquivo do extrato").setInputFiles({ name: "extrato.ofx", mimeType: "application/x-ofx", buffer: Buffer.from(ofx) });
  await page.getByRole("button", { name: "Importar", exact: true }).click();
  await expect(page.getByText("2 linhas novas, 0 já importadas antes.")).toBeVisible();

  // sending the same file again brings nothing new
  await page.getByLabel("Arquivo do extrato").setInputFiles({ name: "extrato.ofx", mimeType: "application/x-ofx", buffer: Buffer.from(ofx) });
  await page.getByRole("button", { name: "Importar", exact: true }).click();
  await expect(page.getByText("0 linhas novas, 2 já importadas antes.")).toBeVisible();
  await page.getByRole("dialog").getByRole("button", { name: "Fechar" }).click();

  await page.getByRole("link", { name: /Caixa/ }).first().click();
  await page.getByRole("button", { name: /COMPRA MERCADO DO BAIRRO/ }).click();
  const decision = page.getByRole("dialog");
  await expect(decision.getByText("Escolha uma categoria para aceitar")).toBeVisible(); // why Aceitar is off
  await pickCategory(decision, "Mercado");
  await decision.getByRole("button", { name: "Aceitar" }).click();
  // the sheet moves on to the next line instead of closing, says so, and puts the focus on the new title
  await expect(decision.getByRole("heading", { name: "TARIFA BANCARIA" })).toBeFocused();
  // it says which month the transaction counts in, and how many lines are left
  await expect(decision.getByText(`Lançado em ${d.toLocaleDateString("pt-BR", { month: "long" })}.`)).toBeVisible();
  await expect(decision.getByText("Falta 1 linha")).toBeVisible();
  await decision.getByRole("button", { name: "Ignorar" }).click();
  await expect(decision).toBeHidden(); // that was the last one
  await expect(page.getByRole("status").filter({ hasText: "Linha ignorada" })).toBeVisible();
  await expect(page.getByText(/Nada para revisar/)).toBeVisible();
  // the toast can undo it: the line comes back, and is ignored again for good
  await page.getByRole("button", { name: "Desfazer" }).click();
  await page.getByRole("button", { name: /TARIFA BANCARIA/ }).click();
  await decision.getByRole("button", { name: "Ignorar" }).click();
  await expect(page.getByText(/Nada para revisar/)).toBeVisible();

  await page.getByRole("link", { name: /Lançamentos/ }).first().click();
  await expect(page.getByText("COMPRA MERCADO DO BAIRRO")).toBeVisible();
  await expect(page.getByText("TARIFA BANCARIA")).toHaveCount(0);
});

test("navigation: three destinations, one way to Ajustes, and the + button", async ({ page }) => {
  await signUpAndEnter(page, "Nina");
  const nav = page.getByRole("navigation", { name: "Navegação" });
  await expect(nav.getByRole("link")).toHaveText([/Visão/, /Lançamentos/, /Caixa/]); // no Divisão without splitting, no Recorrentes
  await expect(page.locator(".wallet-name:visible")).toHaveCount(1); // one wallet switcher per layout, the other is hidden
  await expect(page.getByRole("link", { name: "Ajustes" })).toHaveCount(1);

  await page.getByRole("button", { name: "Novo lançamento" }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.keyboard.press("Escape");

  await page.getByRole("link", { name: "Ajustes" }).click();
  await expect(page).toHaveURL(/\/ajustes/);
});

test("quick add: pickers for category and day, and Esc leaves without saving", async ({ page }) => {
  await signUpAndEnter(page, "Rita");
  await page.getByRole("button", { name: "Novo lançamento" }).click();
  const sheet = page.getByRole("dialog");
  await sheet.getByRole("textbox", { name: "Valor" }).fill("48,90");
  await sheet.getByLabel("Descrição").fill("Padaria de ontem");
  await pickCategory(sheet, "Restaurante");
  await sheet.getByRole("button", { name: /^Quando/ }).click();
  await sheet.getByRole("button", { name: "Ontem" }).click();
  await expect(sheet.getByRole("button", { name: /^Quando/ })).toContainText("Ontem");
  await sheet.getByRole("button", { name: "Salvar", exact: true }).click();
  await expect(sheet).toBeHidden();

  await page.getByRole("link", { name: /Lançamentos/ }).first().click();
  await expect(page.getByText("Padaria de ontem")).toBeVisible();
  await expect(page.getByText(/Ontem,/)).toBeVisible();

  await page.getByRole("button", { name: "Novo lançamento" }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toBeHidden();
  await expect(page.getByText("Padaria de ontem")).toHaveCount(1);
});

test("the overview does not scroll sideways at the narrowest desktop width, even with large amounts", async ({ page, isMobile }) => {
  test.skip(isMobile, "desktop layout only");
  await page.setViewportSize({ width: 900, height: 800 });
  await signUpAndEnter(page, "Vera");
  await page.evaluate(async () => {
    const j = async (u: string, m = "GET", b?: unknown) => (await fetch(u, { method: m, headers: { "Content-Type": "application/json" }, body: b ? JSON.stringify(b) : undefined })).json();
    const w = (await j("/api/me")).wallets[0].id;
    const cats = await j(`/api/wallets/${w}/categories`);
    const iso = new Date().toLocaleDateString("sv"); // local YYYY-MM-DD: the UTC date is already tomorrow late in the evening
    await j(`/api/wallets/${w}/transactions`, "POST", { kind: "income", amountCents: 1820000, description: "Salário", categoryId: cats.find((c: { kind: string }) => c.kind === "income").id, date: iso, paymentMethodId: null });
    await j(`/api/wallets/${w}/transactions`, "POST", { kind: "expense", amountCents: 585433, description: "Aluguel", categoryId: cats.find((c: { kind: string }) => c.kind === "expense").id, date: iso, paymentMethodId: null });
  });
  await page.reload();
  await expect(page.getByText("Para onde foi")).toBeVisible();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(0);
});

test("a 360px phone with five tabs: labels do not overlap, the month fits on one line, nothing scrolls sideways", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  await signUpAndEnter(page, "Rui");
  await page.evaluate(async () => {
    const j = async (u: string, m = "GET", b?: unknown) => (await fetch(u, { method: m, headers: { "Content-Type": "application/json" }, body: b ? JSON.stringify(b) : undefined })).json();
    const w = (await j("/api/me")).wallets[0].id;
    await j(`/api/wallets/${w}`, "PATCH", { splittingEnabled: true });
    await j("/api/me/ai", "PUT", { apiKey: "sk-ant-e2e-fake-key-0000" }); // the key the fake Anthropic server accepts
    await j("/api/me/ai", "PUT", { enabled: true });
  });
  await page.goto("/?m=2026-12"); // "dezembro de 2026", the longest month title
  const tabs = page.locator("nav.tabbar .tab-label");
  await expect(tabs).toHaveCount(5);
  const boxes = await tabs.evaluateAll((els) => els.map((e) => e.getBoundingClientRect()).map((r) => ({ left: r.left, right: r.right })));
  for (let i = 1; i < boxes.length; i++) expect(boxes[i].left, `tab ${i} starts after tab ${i - 1} ends`).toBeGreaterThanOrEqual(boxes[i - 1].right);
  const title = page.locator(".month-title");
  await expect(title).toHaveText(/dezembro de 2026/i);
  expect(await title.evaluate((e) => e.scrollWidth <= e.clientWidth && e.getClientRects().length === 1)).toBe(true);
  for (const path of ["/?m=2026-12", "/lancamentos?m=2026-12", "/divisao", "/chat"]) {
    await page.goto(path);
    await expect(page.locator("nav.tabbar")).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), path).toBeLessThanOrEqual(0);
  }
});

test("the old /recorrentes address lands on Lançamentos", async ({ page }) => {
  await signUpAndEnter(page, "Olga");
  await page.goto("/recorrentes");
  await expect(page).toHaveURL(/lancamentos$/);
  await expect(page.getByRole("heading", { name: "Repetem todo mês" })).toBeVisible();
});

test("long descriptions never make Lançamentos or the Caixa scroll sideways", async ({ page, isMobile }) => {
  if (!isMobile) await page.setViewportSize({ width: 900, height: 800 }); // the narrowest width of the desktop layout
  await signUpAndEnter(page, "Zeca");
  await page.evaluate(async () => {
    const j = async (u: string, m = "GET", b?: unknown) => (await fetch(u, { method: m, headers: { "Content-Type": "application/json" }, body: b ? JSON.stringify(b) : undefined })).json();
    const w = (await j("/api/me")).wallets[0].id;
    const user = (await j("/api/me")).user.id;
    const cats = await j(`/api/wallets/${w}/categories`);
    const cat = cats.find((c: { kind: string }) => c.kind === "expense").id;
    const iso = new Date().toLocaleDateString("sv"); // local YYYY-MM-DD: the UTC date is already tomorrow late in the evening
    const long = "PAG*JOSEDASILVACOMERCIODEALIMENTOSLTDA".repeat(4); // one unbroken token, as banks send them
    await j(`/api/wallets/${w}/transactions`, "POST", { kind: "expense", amountCents: 123456789, description: long, categoryId: cat, date: iso, paymentMethodId: null });
    await j(`/api/wallets/${w}/recurrences`, "POST", { kind: "expense", amountCents: 5590, description: long, categoryId: cat, paymentMethodId: null, paidByUserId: user, dayOfMonth: 5, startDate: iso });
    const acc = await j(`/api/wallets/${w}/bank-accounts`, "POST", { name: "Conta com um nome bem comprido para testar" });
    const ofx = `OFXHEADER:100\n\n<OFX><BANKTRANLIST>\n<STMTTRN><TRNTYPE>X<DTPOSTED>${iso.replace(/-/g, "")}<TRNAMT>-9999999.99<FITID>L1<MEMO>${long}</STMTTRN>\n</BANKTRANLIST></OFX>`;
    const f = new FormData();
    f.set("format", "ofx");
    f.set("file", new File([ofx], "x.ofx"));
    await fetch(`/api/wallets/${w}/bank-accounts/${acc.id}/import`, { method: "POST", body: f });
  });
  for (const path of ["/lancamentos", "/caixa"]) {
    await page.goto(path);
    await expect(page.getByText(/PAG\*JOSEDASILVA/).first()).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), path).toBeLessThanOrEqual(0);
  }
});

test("old Ajustes addresses still work, and inviting someone who has no account says so", async ({ page }) => {
  await signUpAndEnter(page, "Iara");
  await page.goto("/ajustes?s=bancos");
  await expect(page).toHaveURL(/\/ajustes\/bancos$/);
  await expect(page.getByRole("button", { name: "Nova conta bancária" })).toBeVisible();

  await page.goto("/ajustes/pessoas");
  await page.getByRole("button", { name: "Convidar alguém" }).click();
  await page.getByLabel("E-mail do convidado").fill("ninguem@example.com");
  await page.getByRole("button", { name: "Convidar", exact: true }).click();
  await expect(page.getByRole("dialog").getByRole("alert")).toBeVisible();
});

test("no Ajustes screen scrolls sideways, even with long names", async ({ page, isMobile }) => {
  if (!isMobile) await page.setViewportSize({ width: 900, height: 800 });
  await signUpAndEnter(page, "Jair");
  const long = "UmNomeMuitoLongoSemEspacosParaTestarOTransbordoDaLista".repeat(2);
  await page.evaluate(async (name) => {
    const j = async (u: string, m = "GET", b?: unknown) => (await fetch(u, { method: m, headers: { "Content-Type": "application/json" }, body: b ? JSON.stringify(b) : undefined })).json();
    const w = (await j("/api/me")).wallets[0].id;
    await j(`/api/wallets/${w}/categories`, "POST", { kind: "expense", name: name.slice(0, 40), icon: "🐶", color: "#0E6577", essentiality: "essential" });
    await j(`/api/wallets/${w}/bank-accounts`, "POST", { name: name.slice(0, 60) });
    await j(`/api/wallets/${w}/payment-methods`, "POST", { name: name.slice(0, 40), icon: "💳" });
  }, long);
  for (const section of ["perfil", "carteira", "pessoas", "categorias", "pagamentos", "orcamentos", "bancos", "recorrentes", "aparencia"]) {
    await page.goto(`/ajustes/${section}`);
    await expect(page.getByRole("heading", { level: 1 }).first()).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), section).toBeLessThanOrEqual(0);
  }
});

test("Divisão does not scroll sideways, even with a long unbroken note", async ({ browser, isMobile }) => {
  const { ana } = await pairUp(browser);
  if (!isMobile) await ana.setViewportSize({ width: 900, height: 800 });
  await ana.evaluate(async () => {
    const j = async (u: string, m = "GET", b?: unknown) => (await fetch(u, { method: m, headers: { "Content-Type": "application/json" }, body: b ? JSON.stringify(b) : undefined })).json();
    const me = await j("/api/me");
    const w = me.wallets[0].id;
    const members = await j(`/api/wallets/${w}/members`);
    const other = members.find((m: { userId: number }) => m.userId !== me.user.id).userId;
    const iso = new Date().toLocaleDateString("sv"); // local YYYY-MM-DD: the UTC date is already tomorrow late in the evening
    await j(`/api/wallets/${w}/settlements`, "POST", { fromUserId: other, toUserId: me.user.id, amountCents: 123456789, date: iso, note: "PIXDOALUGUELDOAPARTAMENTOCENTRAL".repeat(5) });
  });
  await ana.goto("/divisao");
  await expect(ana.getByText(/PIXDOALUGUEL/)).toBeVisible();
  expect(await ana.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
});

test("a real double click on Excluir does not confirm the deletion", async ({ page }) => {
  await signUpAndEnter(page, "Lia");
  await page.evaluate(async () => {
    const j = async (u: string, m = "GET", b?: unknown) => (await fetch(u, { method: m, headers: { "Content-Type": "application/json" }, body: b ? JSON.stringify(b) : undefined })).json();
    const w = (await j("/api/me")).wallets[0].id;
    await j(`/api/wallets/${w}/payment-methods`, "POST", { name: "Cheque", icon: "🧾" });
    const cats = await j(`/api/wallets/${w}/categories`);
    const iso = new Date().toLocaleDateString("sv"); // local YYYY-MM-DD: the UTC date is already tomorrow late in the evening
    await j(`/api/wallets/${w}/transactions`, "POST", { kind: "expense", amountCents: 1990, description: "Padaria", categoryId: cats.find((c: { kind: string }) => c.kind === "expense").id, date: iso, paymentMethodId: null });
  });
  await page.goto("/ajustes/pagamentos");
  await page.getByRole("button", { name: /Cheque/ }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Excluir forma de pagamento" }).dblclick();
  // still asking: the deletion needs its own, deliberate click
  await expect(page.getByRole("dialog").getByRole("button", { name: "Confirmar exclusão" })).toBeVisible();
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.reload();
  await expect(page.getByRole("button", { name: /Cheque/ })).toBeVisible();

  // the same for a transaction
  await page.goto("/lancamentos");
  await page.getByRole("button", { name: /Padaria/ }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Excluir lançamento" }).dblclick();
  await expect(page.getByRole("dialog").getByRole("button", { name: "Confirmar exclusão" })).toBeVisible();
  await page.reload();
  await expect(page.getByRole("button", { name: /Padaria/ })).toBeVisible();
});

test("you can change your own name, and it shows everywhere", async ({ page }) => {
  await signUpAndEnter(page, "Lia");
  await page.goto("/ajustes/perfil");
  await page.getByLabel("Seu nome").fill("Lia Maria");
  await page.getByLabel("Seu nome").focus();
  const row = await page.locator('form.list-row').boundingBox();
  const group = await page.locator('.settings-detail .list-group').boundingBox();
  // the focus ring sits 4px outside the row and is 2px wide: it must keep clear of the edge of the white block (6px, and as much air as on the sides)
  expect(row!.y - group!.y).toBeGreaterThanOrEqual(16);
  await page.getByRole("button", { name: "Salvar nome" }).click();
  await expect(page.getByRole("button", { name: "Salvar nome" })).toBeHidden();
  await page.reload();
  await expect(page.getByLabel("Seu nome")).toHaveValue("Lia Maria");
});

test("a person changes the provisional password and signs in with the new one", async ({ page }) => {
  const email = await signUpAndEnter(page, "Nina");
  await page.goto("/ajustes/perfil");
  await page.getByRole("button", { name: /Alterar senha/ }).click();
  const sheet = page.getByRole("dialog");
  await sheet.getByLabel("Senha atual", { exact: true }).fill("errada-errada");
  await sheet.getByLabel("Nova senha", { exact: true }).fill("minha-senha-nova");
  await sheet.getByLabel("Repetir a nova senha").fill("minha-senha-nova");
  await sheet.getByRole("button", { name: "Alterar senha" }).click();
  await expect(sheet.getByRole("alert")).toBeVisible(); // wrong current password: the sheet stays open

  await sheet.getByLabel("Senha atual", { exact: true }).fill(password);
  await sheet.getByRole("button", { name: "Alterar senha" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Senha alterada" })).toBeVisible();

  await page.getByRole("link", { name: "Ajustes" }).first().click();
  await page.getByRole("button", { name: "Sair" }).click();
  await page.getByLabel("E-mail").fill(email);
  await page.getByLabel("Senha", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Entrar" }).click();
  await expect(page.getByText("E-mail ou senha incorretos")).toBeVisible(); // the old password is gone

  await page.getByLabel("Senha", { exact: true }).fill("minha-senha-nova");
  await page.getByRole("button", { name: "Entrar" }).click();
  await expect(page.getByText("Saldo do mês")).toBeVisible();
});

test("recurring entries still to come show as 'a receber'/'a pagar' and in Próximos, this month and the next", async ({ page }) => {
  await signUpAndEnter(page, "Rui");
  // days relative to the real date: the income on the month's last day (later than today unless today is the last day)
  const lastDayToday = await page.evaluate(async () => {
    const j = async (u: string, m = "GET", b?: unknown) => (await fetch(u, { method: m, headers: { "Content-Type": "application/json" }, body: b ? JSON.stringify(b) : undefined })).json();
    const pad = (n: number) => String(n).padStart(2, "0");
    const now = new Date();
    const last = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
    const next = new Date(now.getFullYear(), now.getMonth() + 1, 1);
    const thisFirst = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-01`;
    const nextFirst = `${next.getFullYear()}-${pad(next.getMonth() + 1)}-01`;
    const me = await j("/api/me");
    const w = me.wallets[0].id;
    const cats = await j(`/api/wallets/${w}/categories`);
    const cat = (k: string) => cats.find((c: { kind: string }) => c.kind === k).id;
    const isLast = now.getDate() === last;
    await j(`/api/wallets/${w}/recurrences`, "POST", { kind: "income", amountCents: 500000, description: "Salário extra", categoryId: cat("income"), paymentMethodId: null, paidByUserId: me.user.id, dayOfMonth: 31, startDate: isLast ? nextFirst : thisFirst });
    await j(`/api/wallets/${w}/recurrences`, "POST", { kind: "expense", amountCents: 8990, description: "Seguro", categoryId: cat("expense"), paymentMethodId: null, paidByUserId: me.user.id, dayOfMonth: 10, startDate: nextFirst });
    return isLast;
  });
  await page.reload();
  const upcoming = page.getByRole("heading", { name: "Próximos" }).locator("..");
  if (!lastDayToday) {
    await expect(page.getByText("+ R$ 5.000,00 a receber")).toBeVisible();
    await expect(page.getByText(/Previsto para o fim do mês/)).toContainText("5.000,00");
    await expect(upcoming.getByText("Salário extra")).toBeVisible();
    await expect(page.getByText(/a pagar$/)).toHaveCount(0);
  }

  await page.getByRole("button", { name: "Próximo mês" }).click();
  await expect(page.getByText("+ R$ 5.000,00 a receber")).toBeVisible();
  await expect(page.getByText("+ R$ 89,90 a pagar")).toBeVisible();
  await expect(page.getByText(/Nada lançado/)).toHaveCount(0);
  await expect(upcoming.getByText("Salário extra")).toBeVisible();
  await expect(upcoming.getByText("Seguro")).toBeVisible();
  await expect(upcoming.getByText("previsto")).toHaveCount(2);

  await page.getByRole("link", { name: /Lançamentos/ }).first().click();
  await expect(upcoming.getByText("Seguro")).toBeVisible();
  await expect(page.getByText("+ R$ 89,90 a pagar")).toBeVisible();
});

test("an expense typed with a date in the next month is still to come, not spent", async ({ page }) => {
  await signUpAndEnter(page, "Lia");
  await addExpense(page, "48,90", "Padaria");
  const nextDay = await page.evaluate(() => {
    const d = new Date();
    const next = new Date(d.getFullYear(), d.getMonth() + 1, 11);
    return `${next.getFullYear()}-${String(next.getMonth() + 1).padStart(2, "0")}-11`;
  });
  await page.getByRole("button", { name: "Novo lançamento" }).first().click();
  const sheet = page.getByRole("dialog");
  await sheet.getByRole("textbox", { name: "Valor" }).fill("275,00");
  await sheet.getByLabel("Descrição").fill("Limpeza placas solares");
  await pickCategory(sheet, "Mercado");
  await sheet.getByRole("button", { name: /^Quando/ }).click();
  await sheet.getByLabel("Data do lançamento").fill(nextDay);
  await sheet.getByRole("button", { name: "Voltar" }).click();
  await sheet.getByRole("button", { name: "Salvar", exact: true }).click();
  await expect(sheet).toBeHidden();

  // this month: only what was spent
  await expect(page.getByText("Saiu").locator("..")).toContainText("48,90");
  await expect(page.getByText("Saiu").locator("..")).not.toContainText("275,00");
  await expect(page.getByText("Limpeza placas solares")).toHaveCount(0);

  await page.getByRole("button", { name: "Próximo mês" }).click();
  const upcoming = page.getByRole("heading", { name: "Próximos" }).locator("..");
  await expect(upcoming.getByText("Limpeza placas solares")).toBeVisible();
  await expect(upcoming.getByText("previsto")).toHaveCount(1);
  await expect(page.getByText("+ R$ 275,00 a pagar")).toBeVisible();
  await expect(page.locator(".balance")).toHaveText("R$0,00");
  await expect(page.getByText(/Previsto para o fim do mês/)).toContainText("275,00");
  await expect(page.getByRole("heading", { name: "Recentes" })).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Para onde foi" })).toHaveCount(0);

  // it is a real transaction: tapping it opens its edit sheet
  await upcoming.getByRole("button", { name: /Limpeza placas solares/ }).click();
  await expect(page.getByRole("dialog").getByLabel("Descrição")).toHaveValue("Limpeza placas solares");
});

test("a credit card: a purchase after the closing counts in the next invoice's month", async ({ page }) => {
  await signUpAndEnter(page, "Caio");
  await page.goto("/ajustes/cartoes");
  await page.getByRole("button", { name: "Novo cartão" }).click();
  const sheet = page.getByRole("dialog");
  await sheet.getByLabel("Nome do cartão").fill("Cartão Black");
  await sheet.getByLabel("Final do cartão").fill("1234");
  await sheet.getByLabel("Compras até o dia").fill("20");
  await sheet.getByLabel("Vence no dia").fill("27");
  await expect(sheet.getByText("Melhor dia de compra: 21")).toBeVisible();
  await sheet.getByRole("button", { name: "Criar" }).click();
  await expect(sheet).toBeHidden();
  await expect(page.getByRole("button", { name: /Cartão Black/ })).toContainText("fecha 20 · vence 27 · final 1234");
  // it is also a payment method, managed only from Cartões de crédito
  await page.goto("/ajustes/pagamentos");
  await expect(page.getByRole("link", { name: /Cartão Black/ })).toContainText("Em Cartões de crédito");

  // a purchase on the 21st two months ago closes in last month's invoice, already due (paid): it counts as spent there
  await page.evaluate(async () => {
    const j = async (u: string, m = "GET", b?: unknown) => (await fetch(u, { method: m, headers: { "Content-Type": "application/json" }, body: b ? JSON.stringify(b) : undefined })).json();
    const now = new Date();
    const prev = new Date(now.getFullYear(), now.getMonth() - 2, 21);
    const date = `${prev.getFullYear()}-${String(prev.getMonth() + 1).padStart(2, "0")}-21`;
    const me = await j("/api/me");
    const w = me.wallets[0].id;
    const cat = (await j(`/api/wallets/${w}/categories`)).find((c: { kind: string }) => c.kind === "expense").id;
    const card = (await j(`/api/wallets/${w}/payment-methods`)).find((p: { name: string }) => p.name === "Cartão Black").id;
    await j(`/api/wallets/${w}/transactions`, "POST", { kind: "expense", amountCents: 8700, description: "Jantar no cartão", categoryId: cat, paymentMethodId: card, paidByUserId: me.user.id, date });
  });
  await page.goto("/");
  await page.getByRole("link", { name: /Lançamentos/ }).first().click();
  await page.getByRole("button", { name: "Mês anterior" }).click();
  const row = page.getByRole("button", { name: /Jantar no cartão/ });
  await expect(row).toBeVisible();
  await expect(row.getByText(/^fatura de /)).toBeVisible();
  await expect(page.getByText("Saiu").locator("..")).toContainText("87,00");

  await page.getByRole("button", { name: "Mês anterior" }).click();
  await expect(page.getByText("Jantar no cartão")).toHaveCount(0);
});
