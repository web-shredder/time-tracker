/*
  One icon set for the app: Lucide, drawn at 16px with a 1.75 stroke
  (14px for chevrons). Import icons from here so size and stroke match.
*/
import type { LucideIcon, LucideProps } from "lucide-react";
import {
  BookOpen,
  LogIn,
  MailPlus,
  Bot,
  CalendarRange,
  ExternalLink,
  KeyRound,
  Link2,
  Unlink,
  GripVertical,
  ServerCog,
  UserX,
  Tag,
  UsersRound,
  ListTree,
  Archive,
  ArchiveRestore,
  ArrowLeft,
  Building2,
  ChartColumn,
  CircleAlert,
  CircleCheck,
  CircleQuestionMark,
  Download,
  TrendingDown,
  TrendingUp,
  Check,
  ChevronDown,
  ChevronUp,
  ChevronLeft,
  ChevronRight,
  ChevronsUpDown,
  LayoutGrid,
  Clock,
  Copy,
  CopyPlus,
  FolderKanban,
  ListChecks,
  Lock,
  LockOpen,
  LogOut,
  Pencil,
  Plus,
  Search,
  Settings2,
  Trash2,
  UserMinus,
  UserPlus,
  Users,
  CircleDollarSign,
  X,
  Minus,
  Upload,
  ImageUp,
  Play,
  Square,
  RefreshCw,
  Ellipsis,
  Timer,
  MessageSquareText,
  SquarePen,
  ArrowUp,
  Bell,
  CalendarClock,
  CalendarX2,
  Hourglass,
  CircleX,
  Repeat,
  FileText,
  CheckCheck,
  CalendarPlus,
  Columns3Cog,
  RotateCcw,
  CircleDashed,
  ChartLine,
  Globe,
  CalendarDays,
  EyeOff,
  Ban,
  ReceiptText,
  Receipt,
  FilePen,
  Banknote,
  Mail,
  CircleSlash,
  Contact,
  Paperclip,
  Undo2,
} from "lucide-react";

function make(Glyph: LucideIcon, defaultSize = 16) {
  function Icon({ size = defaultSize, strokeWidth = 1.75, ...rest }: LucideProps) {
    return <Glyph size={size} strokeWidth={strokeWidth} aria-hidden="true" focusable="false" {...rest} />;
  }
  Icon.displayName = `Icon(${Glyph.displayName ?? "glyph"})`;
  return Icon;
}

export const IconAdd = make(Plus);
export const IconHelp = make(CircleQuestionMark);
export const IconDocs = make(BookOpen);
export const IconEdit = make(Pencil);
export const IconDelete = make(Trash2);
export const IconDuplicate = make(CopyPlus);
export const IconCopy = make(Copy);
export const IconClose = make(X);
export const IconPrevious = make(ChevronLeft);
export const IconNext = make(ChevronRight);
export const IconChevronDown = make(ChevronDown, 14);
export const IconChevronsUpDown = make(ChevronsUpDown, 14);
export const IconMoveUp = make(ChevronUp);
export const IconMoveDown = make(ChevronDown);
export const IconCheck = make(Check, 16);
export const IconBack = make(ArrowLeft, 16);
export const IconSearch = make(Search);
export const IconArchive = make(Archive);
export const IconRestore = make(ArchiveRestore);
export const IconRemove = make(Minus);
export const IconRemovePerson = make(UserMinus);
export const IconInvite = make(UserPlus);
export const IconRates = make(CircleDollarSign);
export const IconLock = make(Lock);
export const IconUnlock = make(LockOpen);
export const IconSignOut = make(LogOut);
export const IconSignIn = make(LogIn);
export const IconImport = make(Upload);
export const IconUploadImage = make(ImageUp);
export const IconFetch = make(RefreshCw);
export const IconPlay = make(Play);
export const IconStop = make(Square);
export const IconMore = make(Ellipsis);
export const IconTimer = make(Timer);
export const IconAssistant = make(MessageSquareText);
export const IconNewConversation = make(SquarePen);
export const IconSend = make(ArrowUp);
export const IconExport = make(Download);
export const IconOver = make(CircleAlert);
export const IconProjectedOver = make(TrendingUp);
export const IconUnder = make(TrendingDown);
export const IconOnTrack = make(CircleCheck);
export const IconNotices = make(Bell);
export const IconNoticeSoon = make(CalendarClock);
export const IconEnding = make(CalendarX2);
export const IconEnded = make(CircleX);
export const IconRenew = make(Repeat);
export const IconDocument = make(FileText);
export const IconMarkAllRead = make(CheckCheck);
export const IconAddContract = make(CalendarPlus);

export const IconTime = make(Clock);
export const IconProjects = make(FolderKanban);
export const IconClients = make(Building2);
export const IconTasks = make(ListChecks);
export const IconTeam = make(Users);
export const IconReports = make(ChartColumn);
export const IconSettings = make(Settings2);
// Table menu: column settings, and the reset item inside it.
export const IconColumns = make(Columns3Cog);
export const IconReset = make(RotateCcw);
// A retainer with no hour allotment.
export const IconNoHours = make(CircleDashed);
/** A project whose start date is still ahead. */
export const IconNotStarted = make(Hourglass);
export const IconTrends = make(ChartLine);
/** A project open to the whole workspace. */
export const IconOpenToAll = make(Globe, 14);

/* Groups */
export const IconGroups = make(Tag);
export const IconAddTeam = make(UsersRound);
export const IconDrag = make(GripVertical);
export const IconTree = make(ListTree);

/* Google Calendar suggestions */
export const IconCalendarEvent = make(CalendarDays);
/** "Not work": hide one calendar event. */
export const IconNotWork = make(EyeOff);
/** "Never suggest events named ...". */
export const IconNeverSuggest = make(Ban);
export const IconInstallation = make(ServerCog);
export const IconDeleteAccount = make(UserX);

// Asana, AI usage and API tokens (2026-12-01).
export const IconAiUsage = make(Bot);
export const IconApiToken = make(KeyRound);
export const IconLink = make(Link2);
export const IconUnlink = make(Unlink);
export const IconOpenExternal = make(ExternalLink, 14);
export const IconForecast = make(CalendarRange);

// Invitation emails (2026-12-01).
/** "Send again": the invitation email. */
export const IconResendInvite = make(MailPlus);

// Invoices, estimates and expenses.
export const IconFeatures = make(LayoutGrid);
export const IconInvoices = make(ReceiptText);
export const IconEstimates = make(FilePen);
export const IconExpenses = make(Receipt);
export const IconPayment = make(Banknote);
export const IconEmail = make(Mail);
export const IconWriteOff = make(CircleSlash);
export const IconContacts = make(Contact);
export const IconReceipt = make(Paperclip);
export const IconReturnToDraft = make(Undo2);
