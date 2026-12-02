import type { Guide } from "./types";

export const sendAnEstimate: Guide = {
  slug: "send-an-estimate",
  title: "Send an estimate",
  description: "Turn on estimates, write an estimate, send it, let the client accept it online, and turn it into an invoice and a project.",
  lead: "At the end of this guide a client has an estimate they can accept or decline on its web page, and an accepted estimate becomes a draft invoice and, if you choose, a fixed-fee project.",
  before: [
    "You are an Owner or Admin of the workspace.",
    "The client's billing contact saved on the client's page. [Send an invoice](/help/send-an-invoice) shows how.",
    "The work you are quoting, line by line.",
  ],
  sections: [
    {
      id: "turn-on",
      title: "Turn on estimates",
      steps: [
        { do: "Open **Settings** in the left menu." },
        {
          do: "Under **Modules**, switch **Estimates** on.",
          see: "Estimates appears in the left menu.",
          image: { src: "send-an-estimate/01-modules.webp", alt: "Settings, Modules, with the Estimates switch turned on." },
        },
      ],
      after: ["To turn an accepted estimate into an invoice, switch **Invoices** on too."],
    },
    {
      id: "write",
      title: "Write the estimate",
      steps: [
        { do: "Open **Estimates** in the left menu." },
        { do: "Press **New estimate**." },
        { do: "Choose the client and the issue date, and press **Create estimate**.", see: "The estimate opens as a draft." },
        { do: "Enter a subject above the lines." },
        { do: "Press **Add line** for each part of the work." },
        {
          do: "Enter each line's description, quantity and unit price.",
          see: "The amounts and the total change as you type.",
          image: { src: "send-an-estimate/02-lines.webp", alt: "A draft estimate with two lines, their amounts and the total." },
        },
        { do: "Press **Save changes**." },
      ],
    },
    {
      id: "send",
      title: "Send the estimate",
      steps: [
        { do: "Press **Send estimate**." },
        {
          do: "Check the contact in **To** and press **Send estimate** in the dialog.",
          see: "The estimate shows Sent.",
        },
      ],
    },
    {
      id: "answer",
      title: "The client's answer",
      before: ["The email links to the estimate's web page. The client types their name and presses Accept estimate or Decline. They need no account."],
      steps: [
        {
          do: "Open the estimate after the client answers.",
          see: "The side panel shows who accepted or declined it and when.",
          image: { src: "send-an-estimate/03-public.webp", alt: "The estimate's web page as the client sees it, with a field for their name and the Accept estimate button." },
        },
      ],
      after: ["If the client answered by phone or email, press **More estimate actions** and choose **Mark accepted** or **Mark declined**."],
    },
    {
      id: "convert",
      title: "Turn it into an invoice",
      steps: [
        { do: "On an accepted estimate, press **Create invoice**." },
        { do: "Choose the issue date and the payment term." },
        {
          do: "Switch **Also create a fixed-fee project** on to make a project with the estimate's total as its fee, and enter its hours budget.",
          image: { src: "send-an-estimate/04-convert.webp", alt: "The Create invoice dialog with a project name and an hours budget filled in." },
        },
        { do: "Press **Create invoice**.", see: "The draft invoice opens with the estimate's lines." },
      ],
    },
  ],
  trouble: [
    {
      problem: "There is no Create invoice button on an accepted estimate.",
      fix: "Invoices are off in this workspace. An Owner or Admin switches Invoices on in Settings, Modules.",
    },
    {
      problem: "The client says the link shows that the estimate is no longer available.",
      fix: "The estimate was returned to draft, or Estimates was switched off. Send it again from the estimate's page.",
    },
  ],
};
