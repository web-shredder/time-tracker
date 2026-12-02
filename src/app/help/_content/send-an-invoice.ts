import type { Guide } from "./types";

export const sendAnInvoice: Guide = {
  slug: "send-an-invoice",
  title: "Send an invoice",
  description: "Turn on invoices, make an invoice from tracked time, send it by email with its PDF, and record the payment when it arrives.",
  lead: "At the end of this guide a client has an invoice in their inbox with a link to its web page, and the invoice shows as paid once you record the payment.",
  before: [
    "You are an Owner or Admin of the workspace.",
    "Billable time logged on the client's projects, with billable rates set for the people or the projects.",
    "The email address of the person who pays the client's invoices.",
  ],
  sections: [
    {
      id: "turn-on",
      title: "Turn on invoices",
      steps: [
        { do: "Open **Settings** in the left menu." },
        {
          do: "Under **Modules**, switch **Invoices** on.",
          see: "Invoices appears in the left menu.",
          image: { src: "send-an-invoice/01-modules.webp", alt: "Settings, Modules, with the Invoices switch turned on and its sentence beside it." },
        },
        { do: "Press **Invoice and estimate settings**." },
        { do: "Enter your address and tax ID under **Document header** and press **Save header**.", see: "They print on each invoice under your workspace's name and logo." },
        { do: "Enter how clients pay you under **Payment instructions** and press **Save instructions**." },
      ],
      after: [
        "Note: The app records payments you enter. It does not take card or bank payments. The payment link you add in Payment instructions is printed on the invoice for the client to use.",
      ],
    },
    {
      id: "contacts",
      title: "Save the client's billing contact",
      steps: [
        { do: "Open **Clients** in the left menu." },
        { do: "Press **More actions** at the end of the client's row." },
        { do: "Choose **Contacts**." },
        { do: "Press **Add contact**." },
        {
          do: "Enter the person's name, email address and title, and press **Add contact** in the dialog.",
          image: { src: "send-an-invoice/02-contact.webp", alt: "The Add contact dialog with a name, an email address and a title filled in." },
        },
      ],
    },
    {
      id: "make",
      title: "Make the invoice from tracked time",
      steps: [
        { do: "Open **Invoices** in the left menu." },
        { do: "Press **New invoice**.", see: "From tracked time is selected." },
        {
          do: "Choose the client, the dates and the projects to invoice.",
          image: { src: "send-an-invoice/03-from-time.webp", alt: "New invoice, From tracked time, with a client, last month's dates and one project chosen." },
        },
        { do: "Choose how to group the time in **Time**, such as **One line per task**." },
        {
          do: "Press **Preview lines** and check the hours and amounts.",
          image: { src: "send-an-invoice/04-preview.webp", alt: "The preview of the invoice lines with hours, the billable rate and the amount of each line." },
        },
        {
          do: "Press **Create invoice**.",
          see: "The invoice opens as a draft. Its time entries are marked billed on it.",
          image: { src: "send-an-invoice/05-draft.webp", alt: "A draft invoice drawn as the client will see it, with the amount due and its history beside it." },
        },
        { do: "Change a line, the subject or the notes on the invoice if you need to, then press **Save changes**." },
      ],
    },
    {
      id: "send",
      title: "Send the invoice",
      steps: [
        { do: "Press **Send invoice**." },
        {
          do: "Check the contact in **To**, read the message, and keep **Attach the PDF** on.",
          image: { src: "send-an-invoice/06-send.webp", alt: "The Send invoice dialog with the billing contact checked, the subject and the message." },
        },
        {
          do: "Press **Send invoice** in the dialog.",
          see: "The invoice shows Sent and its history lists the email. When the client opens the link, the history shows Viewed by the client.",
        },
      ],
      after: ["Once an invoice is sent, its time entries are locked. An Owner or Admin can remove an entry from the invoice to change it."],
    },
    {
      id: "paid",
      title: "Record the payment",
      steps: [
        { do: "Open the invoice when the money arrives." },
        { do: "Press **Record payment**." },
        {
          do: "Check the amount and the date, add a note such as a check number, and press **Record payment**.",
          see: "When the payments reach the total, the invoice shows Paid.",
          image: { src: "send-an-invoice/07-payment.webp", alt: "The Record payment dialog with the amount due filled in and today's date." },
        },
      ],
    },
  ],
  trouble: [
    {
      problem: "Preview lines says no billable time is left to invoice.",
      fix: "The entries in those dates are on another invoice or are not billable. Open Invoices, Uninvoiced to see what each project has left.",
    },
    {
      problem: "The Send invoice button is grayed out.",
      fix: "Save your changes first. The invoice sends what is saved.",
    },
    {
      problem: "The send dialog says email is not set up.",
      fix: "Your time tracker has no email provider. Press the link icon on the invoice to copy its web address and send it yourself.",
    },
  ],
};
