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

const SPACE_MENU_ICONS: Readonly<Record<string, LucideIconData>> = {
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

export function spaceMenuIcon(name?: string): LucideIconData {
  return name && Object.hasOwn(SPACE_MENU_ICONS, name)
    ? SPACE_MENU_ICONS[name]
    : AppWindow;
}
