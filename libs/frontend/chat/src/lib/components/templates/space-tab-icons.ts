import {
  AppWindow,
  BarChart3,
  FileText,
  Folder,
  Globe,
  Home,
  Inbox,
  Layers,
  LayoutDashboard,
  List,
  Package,
  Settings,
  Sparkles,
  Terminal,
  Users,
  Wrench,
  type LucideIconData,
} from 'lucide-angular';

/**
 * Small static Lucide icon map for Space navbar entries (Spaces Plan §4.4).
 * Unknown or missing icon names fall back to `AppWindow`.
 */
const SPACE_TAB_ICONS: Readonly<Record<string, LucideIconData>> = {
  'app-window': AppWindow,
  'bar-chart-3': BarChart3,
  'file-text': FileText,
  folder: Folder,
  globe: Globe,
  home: Home,
  inbox: Inbox,
  layers: Layers,
  'layout-dashboard': LayoutDashboard,
  list: List,
  package: Package,
  settings: Settings,
  sparkles: Sparkles,
  terminal: Terminal,
  users: Users,
  wrench: Wrench,
};

export function spaceTabIcon(name?: string): LucideIconData {
  return name && Object.hasOwn(SPACE_TAB_ICONS, name)
    ? SPACE_TAB_ICONS[name]
    : AppWindow;
}
