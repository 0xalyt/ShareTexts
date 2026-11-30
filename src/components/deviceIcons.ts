import { Monitor, MonitorSmartphone, Smartphone, Tablet, Users } from 'lucide-react';

/** One platform vocabulary for tabs, room headers and the presence dock. */
export function deviceIconFor(platform?: string) {
  return platform === 'group' ? Users
    : platform === 'phone' ? Smartphone
    : platform === 'tablet' ? Tablet
    : platform === 'desktop' ? Monitor : MonitorSmartphone;
}
