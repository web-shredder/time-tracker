import type { Guide } from "./types";

export const trackExpenses: Guide = {
  slug: "track-expenses",
  title: "Track expenses",
  description: "Turn on expenses, add an expense with a photo of the receipt, and bill expenses on an invoice.",
  lead: "At the end of this guide your team logs expenses on their projects with receipts, and billable expenses can go on the client's next invoice.",
  before: [
    "An Owner or Admin turns the module on. After that, each person adds their own expenses.",
    "For mileage, the price per mile you reimburse.",
  ],
  sections: [
    {
      id: "turn-on",
      title: "Turn on expenses",
      steps: [
        { do: "Open **Settings** in the left menu." },
        {
          do: "Under **Modules**, switch **Expenses** on.",
          see: "Expenses appears in the left menu for each person.",
          image: { src: "track-expenses/01-modules.webp", alt: "Settings, Modules, with the Expenses switch turned on." },
        },
        { do: "Press **Expense categories** to check the list and the price per mile.", see: "Owners and Admins add, rename and archive categories here." },
      ],
    },
    {
      id: "add",
      title: "Add an expense",
      steps: [
        { do: "Open **Expenses** in the left menu." },
        { do: "Press **Add expense**." },
        { do: "Choose the project, the category and the date." },
        {
          do: "Enter the amount, or for a category such as Mileage, the number of miles.",
          see: "A mileage expense shows the price per mile and the amount.",
        },
        { do: "Enter a note about what it was for." },
        {
          do: "Press **Attach receipt** to choose a photo or a PDF, or **Take photo** on a phone.",
          image: { src: "track-expenses/02-dialog.webp", alt: "The Add expense dialog with a project, the Travel category, an amount, a note and the receipt buttons." },
        },
        {
          do: "Press **Add expense** in the dialog.",
          see: "The expense is listed for the week with a paperclip when it has a receipt.",
          image: { src: "track-expenses/03-list.webp", alt: "The Expenses screen for a month with dates, projects, categories, amounts and receipts." },
        },
      ],
      after: [
        "You can also add an expense from a day on the Time screen.",
        "Note: An expense in a closed month, or on a sent invoice, cannot be changed. The row says why.",
      ],
    },
    {
      id: "bill",
      title: "Bill expenses to the client",
      steps: [
        { do: "Open **Invoices** in the left menu and press **New invoice**." },
        { do: "With **From tracked time** selected, keep **Include billable expenses** on and choose how to group them in **Expenses**." },
        { do: "Press **Preview lines**, then **Create invoice**.", see: "The expenses are marked as on that invoice." },
      ],
      after: ["Invoices must be on for this section. [Send an invoice](/help/send-an-invoice) covers the rest."],
    },
  ],
  trouble: [
    {
      problem: "The receipt does not attach.",
      fix: "A receipt is a PNG, JPEG, WebP or GIF photo, or a PDF, up to 10 MB. Large phone photos are made smaller before they upload.",
    },
    {
      problem: "The billable switch is not shown in the dialog.",
      fix: "Only an Owner, an Admin or the project's manager sets it. Your expense follows the project.",
    },
  ],
};
