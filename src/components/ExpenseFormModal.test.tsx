import { describe, expect, it, vi, beforeEach } from "vitest";
import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithProviders } from "../test/utils";
import ExpenseFormModal from "./ExpenseFormModal";
import type { Expense, GroupDetail } from "../lib/types";
import { api } from "../lib/api";
import { todayLocalISO } from "../lib/dates";

// A different value on every call, so a test can tell a reused key from a
// freshly minted one — which is the whole difference between a retry and a
// duplicate expense.
const { newIdempotencyKey } = vi.hoisted(() => {
  let issued = 0;
  return { newIdempotencyKey: () => `test-idempotency-key-${++issued}` };
});

vi.mock("../lib/api", () => ({
  api: { post: vi.fn(), patch: vi.fn() },
  newIdempotencyKey,
}));

const alice = { id: "alice-id", email: "alice@test.dev", full_name: "Alice", avatar_url: null };
const bob = { id: "bob-id", email: "bob@test.dev", full_name: "Bob", avatar_url: null };
const carol = { id: "carol-id", email: "carol@test.dev", full_name: "Carol", avatar_url: null };

const group: GroupDetail = {
  id: "group-id",
  name: "Trip",
  mode: "SPLIT",
  created_by: alice.id,
  created_at: "2026-01-01T00:00:00Z",
  members: [alice, bob, carol],
};

beforeEach(() => {
  vi.mocked(api.post).mockReset();
  vi.mocked(api.patch).mockReset();
});

async function switchToPercentage() {
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: /percentages/i }));
  return user;
}

describe("ExpenseFormModal — percentage split autofill", () => {
  it("does not autofill while more than one member is still empty", async () => {
    renderWithProviders(
      <ExpenseFormModal group={group} expense={null} onClose={vi.fn()} onSaved={vi.fn()} />,
    );
    const user = await switchToPercentage();

    const percentageInputs = screen
      .getAllByRole("textbox")
      .filter((el) => el.className.includes("text-right"));
    // Set Alice = 60; Bob and Carol remain empty -> not "the sole empty one".
    await user.type(percentageInputs[0], "60");

    expect(screen.getByText(/Sum of percentages: 60/)).toBeInTheDocument();
    expect(percentageInputs[1]).toHaveAttribute("placeholder", "0");
    expect(percentageInputs[2]).toHaveAttribute("placeholder", "0");
  });

  it("shows the autofilled value as a placeholder and includes it in the sum", async () => {
    const twoMemberGroup: GroupDetail = { ...group, members: [alice, bob] };
    renderWithProviders(
      <ExpenseFormModal
        group={twoMemberGroup}
        expense={null}
        onClose={vi.fn()}
        onSaved={vi.fn()}
      />,
    );
    const user = await switchToPercentage();

    const percentageInputs = screen
      .getAllByRole("textbox")
      .filter((el) => el.className.includes("text-right"));
    expect(percentageInputs).toHaveLength(2);

    await user.type(percentageInputs[0], "70");

    // Bob's field is still empty, but is now the sole empty one -> autofilled.
    expect(percentageInputs[1]).toHaveAttribute("placeholder", "30");
    expect(screen.getByText(/Sum of percentages: 100/)).toBeInTheDocument();
  });

  it("does not autofill when more than one percentage is still empty", async () => {
    renderWithProviders(
      <ExpenseFormModal group={group} expense={null} onClose={vi.fn()} onSaved={vi.fn()} />,
    );
    await switchToPercentage();

    const percentageInputs = screen
      .getAllByRole("textbox")
      .filter((el) => el.className.includes("text-right"));
    expect(percentageInputs).toHaveLength(3);
    // All three empty: none should show an autofilled (non-"0") placeholder.
    percentageInputs.forEach((el) => expect(el).toHaveAttribute("placeholder", "0"));
  });

  it("submits the autofilled percentage as part of the split payload", async () => {
    const twoMemberGroup: GroupDetail = { ...group, members: [alice, bob] };
    vi.mocked(api.post).mockResolvedValue({} as Expense);
    renderWithProviders(
      <ExpenseFormModal
        group={twoMemberGroup}
        expense={null}
        onClose={vi.fn()}
        onSaved={vi.fn()}
      />,
    );
    const user = await switchToPercentage();

    await user.type(screen.getByPlaceholderText("Dinner at Nolio"), "Dinner");
    // Total amount field: use comma decimal input, mirroring Polish input.
    await user.type(screen.getByPlaceholderText("120,50"), "100,00");
    const percentageInputs = screen
      .getAllByRole("textbox")
      .filter((el) => el.className.includes("text-right"));
    await user.type(percentageInputs[0], "70");

    await user.click(screen.getByRole("button", { name: /add expense/i }));

    expect(api.post).toHaveBeenCalledTimes(1);
    const [, payload] = vi.mocked(api.post).mock.calls[0];
    expect(payload).toMatchObject({
      total_amount: "100.00", // comma normalized to dot
      split_type: "PERCENTAGE",
    });
    const splits = (payload as { splits: { user_id: string; percentage: string }[] }).splits;
    expect(splits.find((s) => s.user_id === alice.id)?.percentage).toBe("70");
    expect(splits.find((s) => s.user_id === bob.id)?.percentage).toBe("30");
  });
});

describe("ExpenseFormModal — exact split autofill", () => {
  it("autofills the sole empty amount as total minus the rest and submits it", async () => {
    const twoMemberGroup: GroupDetail = { ...group, members: [alice, bob] };
    vi.mocked(api.post).mockResolvedValue({} as Expense);
    renderWithProviders(
      <ExpenseFormModal
        group={twoMemberGroup}
        expense={null}
        onClose={vi.fn()}
        onSaved={vi.fn()}
      />,
    );
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: /exact amounts/i }));

    await user.type(screen.getByPlaceholderText("Dinner at Nolio"), "Dinner");
    await user.type(screen.getByPlaceholderText("120,50"), "100,00");
    const amountInputs = screen
      .getAllByRole("textbox")
      .filter((el) => el.className.includes("text-right"));
    await user.type(amountInputs[0], "62,50"); // comma decimal, like Polish input

    // Bob's field is the sole empty one: autofilled with the remainder.
    expect(amountInputs[1]).toHaveAttribute("placeholder", "37.50");
    expect(screen.getByText(/Sum of amounts: 100\.00/)).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /add expense/i }));
    const [, payload] = vi.mocked(api.post).mock.calls[0];
    const splits = (payload as { splits: { user_id: string; amount: string }[] }).splits;
    expect(splits.find((s) => s.user_id === alice.id)?.amount).toBe("62.50");
    expect(splits.find((s) => s.user_id === bob.id)?.amount).toBe("37.50");
  });

  it("does not autofill when the entered amounts already exceed the total", async () => {
    const twoMemberGroup: GroupDetail = { ...group, members: [alice, bob] };
    renderWithProviders(
      <ExpenseFormModal
        group={twoMemberGroup}
        expense={null}
        onClose={vi.fn()}
        onSaved={vi.fn()}
      />,
    );
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: /exact amounts/i }));
    await user.type(screen.getByPlaceholderText("120,50"), "50");
    const amountInputs = screen
      .getAllByRole("textbox")
      .filter((el) => el.className.includes("text-right"));
    await user.type(amountInputs[0], "60"); // already over the 50 total
    expect(amountInputs[1]).toHaveAttribute("placeholder", "0,00");
  });
});

describe("ExpenseFormModal — delete from edit view", () => {
  it("shows a red delete button when editing and fires onDelete", async () => {
    const onDelete = vi.fn();
    const expense: Expense = {
      id: "e1",
      group_id: group.id,
      description: "Rent",
      category: "Rent",
      split_type: "EQUAL",
      total_amount: "100.0000",
      currency: "PLN",
      paid_by_user_id: alice.id,
      expense_date: "2026-06-01",
      created_at: "2026-06-01T00:00:00Z",
      created_by: null,
      updated_by: null,
      updated_at: null,
      splits: [{ user_id: alice.id, owed_amount: "100.0000" }],
    };
    renderWithProviders(
      <ExpenseFormModal
        group={group}
        expense={expense}
        onClose={vi.fn()}
        onSaved={vi.fn()}
        onDelete={onDelete}
      />,
    );
    const deleteButton = screen.getByRole("button", { name: /delete expense/i });
    expect(deleteButton.className).toContain("bg-red-600");
    const user = userEvent.setup();
    await user.click(deleteButton);
    expect(onDelete).toHaveBeenCalledTimes(1);
  });

  it("shows no delete button when creating", () => {
    renderWithProviders(
      <ExpenseFormModal group={group} expense={null} onClose={vi.fn()} onSaved={vi.fn()} />,
    );
    expect(screen.queryByRole("button", { name: /delete expense/i })).not.toBeInTheDocument();
  });
});

describe("ExpenseFormModal — category guessed from the description", () => {
  // The picker's accessible name is its aria-label ("Category"), so the
  // selected value has to be read off its text content.
  const selectedCategory = () =>
    screen.getByRole("button", { name: "Category" }).textContent;

  it("follows the description while the category is untouched", async () => {
    renderWithProviders(
      <ExpenseFormModal group={group} expense={null} onClose={vi.fn()} onSaved={vi.fn()} />,
    );
    const user = userEvent.setup();
    const description = screen.getByPlaceholderText("Dinner at Nolio");

    await user.type(description, "Parking");
    expect(selectedCategory()).toBe("Parking");

    // Refining the description re-guesses rather than sticking on the first hit.
    await user.clear(description);
    await user.type(description, "Pizza");
    expect(selectedCategory()).toBe("Dining out");

    await user.clear(description);
    expect(selectedCategory()).toBe("General");
  });

  it("stops guessing once the user picks a category", async () => {
    renderWithProviders(
      <ExpenseFormModal group={group} expense={null} onClose={vi.fn()} onSaved={vi.fn()} />,
    );
    const user = userEvent.setup();

    await user.click(screen.getByRole("button", { name: "Category" }));
    await user.click(screen.getByRole("option", { name: "Gifts" }));
    expect(selectedCategory()).toBe("Gifts");

    await user.type(screen.getByPlaceholderText("Dinner at Nolio"), "Parking");
    expect(selectedCategory()).toBe("Gifts");
  });

  it("leaves an already-categorized expense alone while editing", async () => {
    const expense: Expense = {
      id: "e2",
      group_id: group.id,
      description: "Hotel",
      category: "Hotel",
      split_type: "EQUAL",
      total_amount: "100.0000",
      currency: "PLN",
      paid_by_user_id: alice.id,
      expense_date: "2026-06-01",
      created_at: "2026-06-01T00:00:00Z",
      created_by: null,
      updated_by: null,
      updated_at: null,
      splits: [{ user_id: alice.id, owed_amount: "100.0000" }],
    };
    renderWithProviders(
      <ExpenseFormModal group={group} expense={expense} onClose={vi.fn()} onSaved={vi.fn()} />,
    );
    const user = userEvent.setup();

    const description = screen.getByPlaceholderText("Dinner at Nolio");
    await user.clear(description);
    await user.type(description, "Parking");
    expect(selectedCategory()).toBe("Hotel");
  });
});

describe("ExpenseFormModal — accidental dismissal", () => {
  it("survives a click on the backdrop but still closes via the X button", async () => {
    const onClose = vi.fn();
    const { container } = renderWithProviders(
      <ExpenseFormModal group={group} expense={null} onClose={onClose} onSaved={vi.fn()} />,
    );
    const user = userEvent.setup();
    // A stray click outside the panel must not discard a half-filled form.
    await user.click(container.querySelector(".fixed")!);
    expect(onClose).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "Close" }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe("ExpenseFormModal — metadata-only edits never resubmit financials", () => {
  const percentageExpense: Expense = {
    id: "e9",
    group_id: group.id,
    description: "Rent",
    category: "Rent",
    split_type: "PERCENTAGE",
    total_amount: "1000.0000",
    currency: "PLN",
    paid_by_user_id: alice.id,
    expense_date: "2026-06-01",
    created_at: "2026-06-01T00:00:00Z",
    created_by: null,
    updated_by: null,
    updated_at: null,
    splits: [
      // 333.33/666.67 does not reconstruct to exact percentages — the case
      // where resubmitting financials would silently shift money.
      { user_id: alice.id, owed_amount: "333.3300" },
      { user_id: bob.id, owed_amount: "666.6700" },
    ],
  };
  const twoMemberGroup: GroupDetail = { ...group, members: [alice, bob] };

  it("sends only metadata when just the description changes", async () => {
    vi.mocked(api.patch).mockResolvedValue({} as Expense);
    renderWithProviders(
      <ExpenseFormModal
        group={twoMemberGroup}
        expense={percentageExpense}
        onClose={vi.fn()}
        onSaved={vi.fn()}
      />,
    );
    const user = userEvent.setup();
    const description = screen.getByPlaceholderText("Dinner at Nolio");
    await user.clear(description);
    await user.type(description, "Rent (June)");
    await user.click(screen.getByRole("button", { name: /save changes/i }));

    expect(api.patch).toHaveBeenCalledTimes(1);
    const [, body] = vi.mocked(api.patch).mock.calls[0];
    expect(body).toEqual({
      description: "Rent (June)",
      category: "Rent",
      expense_date: "2026-06-01",
    });
  });

  it("sends the full payload when a financial field changes", async () => {
    vi.mocked(api.patch).mockResolvedValue({} as Expense);
    renderWithProviders(
      <ExpenseFormModal
        group={twoMemberGroup}
        expense={percentageExpense}
        onClose={vi.fn()}
        onSaved={vi.fn()}
      />,
    );
    const user = userEvent.setup();
    const amount = screen.getByPlaceholderText("120,50");
    await user.clear(amount);
    await user.type(amount, "1200.00");
    await user.click(screen.getByRole("button", { name: /save changes/i }));

    const [, body] = vi.mocked(api.patch).mock.calls[0];
    expect(body).toHaveProperty("splits");
    expect(body).toHaveProperty("total_amount", "1200.00");
  });
});

describe("ExpenseFormModal — editing a percentage expense", () => {
  it("derives percentages from stored owed amounts, leaving the last for autofill", () => {
    const expense: Expense = {
      id: "e1",
      group_id: group.id,
      description: "Rent",
      category: "Rent",
      split_type: "PERCENTAGE",
      total_amount: "100.0000",
      currency: "PLN",
      paid_by_user_id: alice.id,
      expense_date: "2026-06-01",
      created_at: "2026-06-01T00:00:00Z",
      created_by: null,
      updated_by: null,
      updated_at: null,
      splits: [
        { user_id: alice.id, owed_amount: "70.0000" },
        { user_id: bob.id, owed_amount: "30.0000" },
      ],
    };
    renderWithProviders(
      <ExpenseFormModal
        group={{ ...group, members: [alice, bob] }}
        expense={expense}
        onClose={vi.fn()}
        onSaved={vi.fn()}
      />,
    );
    // Editing opens directly on the PERCENTAGE tab with values pre-filled.
    const percentageInputs = screen
      .getAllByRole("textbox")
      .filter((el) => el.className.includes("text-right"));
    expect(percentageInputs[0]).toHaveValue("70");
    // Last participant's percentage is intentionally left for the autofill.
    expect(percentageInputs[1]).toHaveValue("");
    expect(percentageInputs[1]).toHaveAttribute("placeholder", "30");
  });
});

describe("ExpenseFormModal — the amount is explained, not echoed back as a 422", () => {
  // The labels are not `htmlFor`-associated, so the placeholder is the handle.
  const amountField = () => screen.getByPlaceholderText("120,50");

  it("explains a zero amount and refuses to submit it", async () => {
    renderWithProviders(
      <ExpenseFormModal group={group} expense={null} onClose={vi.fn()} onSaved={vi.fn()} />,
    );
    const user = userEvent.setup();
    await user.type(screen.getByPlaceholderText("Dinner at Nolio"), "Dinner");
    await user.type(amountField(), "0000.00");

    expect(screen.getByText("Amount must be greater than 0.")).toBeInTheDocument();
    expect(amountField()).toHaveAttribute("aria-invalid", "true");

    const submit = screen.getByRole("button", { name: /add expense/i });
    expect(submit).toBeDisabled();
    await user.click(submit);
    expect(api.post).not.toHaveBeenCalled();
  });

  it("clears the message once the amount is positive", async () => {
    renderWithProviders(
      <ExpenseFormModal group={group} expense={null} onClose={vi.fn()} onSaved={vi.fn()} />,
    );
    const user = userEvent.setup();
    await user.type(amountField(), "0");
    expect(screen.getByText("Amount must be greater than 0.")).toBeInTheDocument();

    await user.clear(amountField());
    await user.type(amountField(), "12,50");
    expect(screen.queryByText("Amount must be greater than 0.")).not.toBeInTheDocument();
    expect(amountField()).toHaveAttribute("aria-invalid", "false");
  });

  it("names the currency's own precision instead of letting the API reject it", async () => {
    renderWithProviders(
      <ExpenseFormModal group={group} expense={null} onClose={vi.fn()} onSaved={vi.fn()} />,
    );
    const user = userEvent.setup();
    await user.type(amountField(), "10.123");
    expect(
      screen.getByText("PLN amounts can have at most 2 decimal places."),
    ).toBeInTheDocument();
  });
});

describe("ExpenseFormModal — arithmetic in the amount field", () => {
  const amountField = () => screen.getByPlaceholderText("120,50");

  it("shows the result while typing and saves it, normalized on blur", async () => {
    vi.mocked(api.post).mockResolvedValue({} as Expense);
    renderWithProviders(
      <ExpenseFormModal group={group} expense={null} onClose={vi.fn()} onSaved={vi.fn()} />,
    );
    const user = userEvent.setup();
    await user.type(screen.getByPlaceholderText("Dinner at Nolio"), "toys for christmas");
    await user.type(amountField(), "20.45 + 16,78");

    // formatMoney separates the amount and the code with a no-break space.
    expect(screen.getByText(/^= 37\.23\sPLN$/)).toBeInTheDocument();
    expect(amountField()).toHaveAttribute("aria-invalid", "false");
    expect(amountField()).toHaveAttribute("aria-describedby", "expense-amount-result");

    await user.tab();
    expect(amountField()).toHaveValue("37.23");
    expect(screen.queryByText(/^= /)).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /add expense/i }));
    expect(api.post).toHaveBeenCalledTimes(1);
    const [, payload] = vi.mocked(api.post).mock.calls[0];
    expect(payload).toHaveProperty("total_amount", "37.23");
  });

  it("submits the result when Enter is pressed inside the field", async () => {
    vi.mocked(api.post).mockResolvedValue({} as Expense);
    renderWithProviders(
      <ExpenseFormModal group={group} expense={null} onClose={vi.fn()} onSaved={vi.fn()} />,
    );
    const user = userEvent.setup();
    await user.type(screen.getByPlaceholderText("Dinner at Nolio"), "Taxi");
    await user.type(amountField(), "0.1 + 0.2{Enter}");

    const [, payload] = vi.mocked(api.post).mock.calls[0];
    expect(payload).toHaveProperty("total_amount", "0.30");
    expect(amountField()).toHaveValue("0.30");
  });

  it("explains an expression it cannot compute and refuses to submit", async () => {
    renderWithProviders(
      <ExpenseFormModal group={group} expense={null} onClose={vi.fn()} onSaved={vi.fn()} />,
    );
    const user = userEvent.setup();
    await user.type(screen.getByPlaceholderText("Dinner at Nolio"), "Dinner");
    await user.type(amountField(), "5 / (2 - 2)");

    expect(screen.getByText("Can't divide by zero.")).toBeInTheDocument();
    expect(amountField()).toHaveAttribute("aria-invalid", "true");
    await user.tab();
    expect(amountField()).toHaveValue("5 / (2 - 2)"); // left for the user to fix

    const submit = screen.getByRole("button", { name: /add expense/i });
    expect(submit).toBeDisabled();
    await user.click(submit);
    expect(api.post).not.toHaveBeenCalled();
  });

  it("refuses a negative result", async () => {
    renderWithProviders(
      <ExpenseFormModal group={group} expense={null} onClose={vi.fn()} onSaved={vi.fn()} />,
    );
    const user = userEvent.setup();
    await user.type(amountField(), "5 - 10");
    expect(
      screen.getByText(/The calculation comes out below zero/),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /add expense/i })).toBeDisabled();
  });

  it("keeps an edit metadata-only when the expression equals the stored amount", async () => {
    vi.mocked(api.patch).mockResolvedValue({} as Expense);
    const expense: Expense = {
      id: "e7",
      group_id: group.id,
      description: "Groceries",
      category: "Groceries",
      split_type: "EQUAL",
      total_amount: "30.0000",
      currency: "PLN",
      paid_by_user_id: alice.id,
      expense_date: "2026-06-01",
      created_at: "2026-06-01T00:00:00Z",
      created_by: null,
      updated_by: null,
      updated_at: null,
      splits: [
        { user_id: alice.id, owed_amount: "10.0000" },
        { user_id: bob.id, owed_amount: "10.0000" },
        { user_id: carol.id, owed_amount: "10.0000" },
      ],
    };
    renderWithProviders(
      <ExpenseFormModal group={group} expense={expense} onClose={vi.fn()} onSaved={vi.fn()} />,
    );
    const user = userEvent.setup();
    await user.clear(amountField());
    await user.type(amountField(), "12,5 + 17.5");
    await user.click(screen.getByRole("button", { name: /save changes/i }));

    expect(amountField()).toHaveValue("30.00");
    const [, body] = vi.mocked(api.patch).mock.calls[0];
    expect(body).toEqual({
      description: "Groceries",
      category: "Groceries",
      expense_date: "2026-06-01",
    });
  });
});

describe("ExpenseFormModal — idempotency key across retries", () => {
  it("resends the same key after a failed attempt", async () => {
    // The failure that matters is the one where the request *arrived* and only
    // the response was lost. The client cannot tell that apart from a request
    // that never landed, so it must retry under the same key and let the
    // server decide — a new key would record the expense twice.
    vi.mocked(api.post)
      .mockRejectedValueOnce(new Error("Failed to fetch"))
      .mockResolvedValueOnce({} as Expense);
    renderWithProviders(
      <ExpenseFormModal group={group} expense={null} onClose={vi.fn()} onSaved={vi.fn()} />,
    );
    const user = userEvent.setup();
    await user.type(screen.getByPlaceholderText("Dinner at Nolio"), "Dinner");
    await user.type(screen.getByPlaceholderText("120,50"), "100,00");

    const submit = screen.getByRole("button", { name: /add expense/i });
    await user.click(submit);
    expect(await screen.findByText("Failed to fetch")).toBeInTheDocument();
    await user.click(submit);

    const keys = vi.mocked(api.post).mock.calls.map(([, , key]) => key);
    expect(keys).toHaveLength(2);
    expect(keys[0]).toBe(keys[1]);
    expect(keys[0]).toBeTruthy();
  });
});

describe("ExpenseFormModal — shared-budget group", () => {
  const sharedGroup: GroupDetail = { ...group, mode: "SHARED", members: [alice, bob] };
  // Recorded before the group became shared, so it is still split 50/50.
  const legacyExpense: Expense = {
    id: "e1",
    group_id: group.id,
    description: "Groceries",
    category: "Groceries",
    split_type: "EQUAL",
    total_amount: "100.0000",
    currency: "PLN",
    paid_by_user_id: alice.id,
    expense_date: "2026-06-01",
    created_at: "2026-06-01T00:00:00Z",
    created_by: null,
    updated_by: null,
    updated_at: null,
    splits: [
      { user_id: alice.id, owed_amount: "50.0000" },
      { user_id: bob.id, owed_amount: "50.0000" },
    ],
  };

  it("offers no split and records the expense as the payer's alone", async () => {
    vi.mocked(api.post).mockResolvedValue({} as Expense);
    renderWithProviders(
      <ExpenseFormModal group={sharedGroup} expense={null} onClose={vi.fn()} onSaved={vi.fn()} />,
    );
    expect(screen.queryByRole("button", { name: /equally/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();

    const user = userEvent.setup();
    await user.type(screen.getByPlaceholderText("Dinner at Nolio"), "Groceries");
    await user.type(screen.getByPlaceholderText("120,50"), "84,20");
    const payer = screen
      .getAllByRole("combobox")
      .find((el) => el.textContent?.includes("Bob")) as HTMLSelectElement;
    await user.selectOptions(payer, bob.id);
    await user.click(screen.getByRole("button", { name: /add expense/i }));

    const [, body] = vi.mocked(api.post).mock.calls[0];
    expect(body).toMatchObject({
      split_type: "EXACT",
      total_amount: "84.20",
      paid_by_user_id: bob.id,
      splits: [{ user_id: bob.id, amount: "84.20" }],
    });
  });

  it("keeps a description edit metadata-only on a row that is still split", async () => {
    vi.mocked(api.patch).mockResolvedValue({} as Expense);
    renderWithProviders(
      <ExpenseFormModal
        group={sharedGroup}
        expense={legacyExpense}
        onClose={vi.fn()}
        onSaved={vi.fn()}
      />,
    );
    const user = userEvent.setup();
    const description = screen.getByPlaceholderText("Dinner at Nolio");
    await user.clear(description);
    await user.type(description, "Groceries (Lidl)");
    await user.click(screen.getByRole("button", { name: /save changes/i }));

    const [, body] = vi.mocked(api.patch).mock.calls[0];
    expect(body).not.toHaveProperty("splits");
  });
});

describe("ExpenseFormModal — repeating an expense with today's date", () => {
  const rent: Expense = {
    id: "rent-nov",
    group_id: group.id,
    description: "Rent",
    category: "Rent",
    split_type: "EXACT",
    total_amount: "3000.0000",
    currency: "PLN",
    paid_by_user_id: alice.id,
    expense_date: "2026-11-01",
    created_at: "2026-11-01T00:00:00Z",
    created_by: null,
    updated_by: null,
    updated_at: null,
    splits: [
      { user_id: alice.id, owed_amount: "1500.0000" },
      { user_id: bob.id, owed_amount: "1000.0000" },
      { user_id: carol.id, owed_amount: "500.0000" },
    ],
  };

  it("offers Repeat in the edit view only, and fires onRepeat", async () => {
    const onRepeat = vi.fn();
    const { unmount } = renderWithProviders(
      <ExpenseFormModal
        group={group}
        expense={rent}
        onClose={vi.fn()}
        onSaved={vi.fn()}
        onRepeat={onRepeat}
      />,
    );
    await userEvent.setup().click(screen.getByRole("button", { name: /repeat with today/i }));
    expect(onRepeat).toHaveBeenCalledTimes(1);
    unmount();

    renderWithProviders(
      <ExpenseFormModal group={group} expense={null} onClose={vi.fn()} onSaved={vi.fn()} />,
    );
    expect(screen.queryByRole("button", { name: /repeat with today/i })).not.toBeInTheDocument();
  });

  it("creates a new expense identical to the template except for today's date", async () => {
    vi.mocked(api.post).mockResolvedValue({} as Expense);
    renderWithProviders(
      <ExpenseFormModal
        group={group}
        expense={null}
        template={rent}
        onClose={vi.fn()}
        onSaved={vi.fn()}
      />,
    );
    expect(screen.getByText("Repeat expense")).toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole("button", { name: /add expense/i }));

    expect(api.patch).not.toHaveBeenCalled();
    const [path, body, key] = vi.mocked(api.post).mock.calls[0];
    expect(path).toBe(`/groups/${group.id}/expenses`);
    expect(key).toBeTruthy();
    expect(body).toEqual({
      description: "Rent",
      category: "Rent",
      split_type: "EXACT",
      total_amount: "3000.00",
      currency: "PLN",
      paid_by_user_id: alice.id,
      expense_date: todayLocalISO(),
      splits: [
        { user_id: alice.id, amount: "1500.00" },
        { user_id: bob.id, amount: "1000.00" },
        { user_id: carol.id, amount: "500.00" },
      ],
    });
  });

  it("copies a percentage split as the exact amounts it came to", async () => {
    vi.mocked(api.post).mockResolvedValue({} as Expense);
    const thirds: Expense = {
      ...rent,
      split_type: "PERCENTAGE",
      total_amount: "100.0000",
      splits: [
        { user_id: alice.id, owed_amount: "33.3400" },
        { user_id: bob.id, owed_amount: "33.3300" },
        { user_id: carol.id, owed_amount: "33.3300" },
      ],
    };
    renderWithProviders(
      <ExpenseFormModal
        group={group}
        expense={null}
        template={thirds}
        onClose={vi.fn()}
        onSaved={vi.fn()}
      />,
    );
    await userEvent.setup().click(screen.getByRole("button", { name: /add expense/i }));

    const [, body] = vi.mocked(api.post).mock.calls[0];
    expect(body).toMatchObject({
      split_type: "EXACT",
      splits: [
        { user_id: alice.id, amount: "33.34" },
        { user_id: bob.id, amount: "33.33" },
        { user_id: carol.id, amount: "33.33" },
      ],
    });
  });

  it("leaves out people who have left the group, and says so", () => {
    const withoutCarol: GroupDetail = { ...group, members: [alice, bob] };
    renderWithProviders(
      <ExpenseFormModal
        group={withoutCarol}
        expense={null}
        template={rent}
        onClose={vi.fn()}
        onSaved={vi.fn()}
      />,
    );
    expect(screen.getByText(/no longer in the group/i)).toBeInTheDocument();
    const checked = screen
      .getAllByRole("checkbox")
      .filter((el) => (el as HTMLInputElement).checked);
    expect(checked).toHaveLength(2);
  });

  it("says nothing when everybody is still there", () => {
    renderWithProviders(
      <ExpenseFormModal
        group={group}
        expense={null}
        template={rent}
        onClose={vi.fn()}
        onSaved={vi.fn()}
      />,
    );
    expect(screen.queryByText(/no longer in the group/i)).not.toBeInTheDocument();
  });
});
