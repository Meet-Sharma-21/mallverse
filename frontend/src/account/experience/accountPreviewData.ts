import earbudsThumb from '../../commerce/gallery/ELEC-EB-001-face.webp'
import headphonesThumb from '../../commerce/gallery/ELEC-HP-001-face.webp'
import laptopThumb from '../../commerce/gallery/ELEC-LP-001-face.webp'
import smartphoneThumb from '../../commerce/gallery/ELEC-SP-001-face.webp'
import smartwatchThumb from '../../commerce/gallery/ELEC-SW-001-face.webp'
import type {
  AccountCustomer,
  AccountOrder,
  AccountSection,
  GuestShoppingSummary,
  SavedAddress,
} from './accountModel.ts'

// Strictly synthetic preview data for visual review in account-preview mode.
// Never imported by production code or connected to real customer sessions or APIs.

export type PreviewPersonaId =
  | 'default-email'
  | 'phone-only'
  | 'unknown-verification'
  | 'empty-states'

export type PreviewPersona = Readonly<{
  id: PreviewPersonaId
  label: string
  customer: AccountCustomer
  orders: readonly AccountOrder[]
  addresses: readonly SavedAddress[]
  shoppingSummary: GuestShoppingSummary
}>

export const SYNTHETIC_ORDERS: readonly AccountOrder[] = [
  {
    reference: 'MV-2026-0194',
    placedAtIso: '2026-12-26T10:15:00Z',
    status: 'shipped',
    currency: 'INR',
    subtotalMinor: 3799800,
    shippingMinor: 0,
    totalMinor: 3799800,
    items: [
      {
        code: 'ELEC-HP-001',
        name: 'White Wireless Headphones',
        variantLabel: 'Pearl White',
        quantity: 1,
        unitPriceMinor: 2499900,
        thumbnailUrl: headphonesThumb,
      },
      {
        code: 'ELEC-EB-001',
        name: 'Wireless Earbuds',
        variantLabel: 'Champagne Case',
        quantity: 1,
        unitPriceMinor: 1299900,
        thumbnailUrl: earbudsThumb,
      },
    ],
    delivery: {
      recipientName: 'Ananya Sharma',
      maskedPhone: '+91 ••••• ••345',
      line1: '14B, Marine Crest Residences, Altamount Road',
      city: 'Mumbai',
      state: 'Maharashtra',
      pinCode: '400026',
      country: 'India',
    },
  },
  {
    reference: 'MV-2026-0181',
    placedAtIso: '2026-12-19T14:30:00Z',
    status: 'processing',
    currency: 'INR',
    subtotalMinor: 12499000,
    shippingMinor: 0,
    totalMinor: 12499000,
    items: [
      {
        code: 'ELEC-LP-001',
        name: 'Laptop',
        variantLabel: 'Brushed Silver · 16 GB',
        quantity: 1,
        unitPriceMinor: 12499000,
        thumbnailUrl: laptopThumb,
      },
    ],
    delivery: {
      recipientName: 'Ananya Sharma',
      maskedPhone: '+91 ••••• ••345',
      line1: '14B, Marine Crest Residences, Altamount Road',
      city: 'Mumbai',
      state: 'Maharashtra',
      pinCode: '400026',
      country: 'India',
    },
  },
  {
    reference: 'MV-2026-0156',
    placedAtIso: '2026-12-08T09:00:00Z',
    status: 'delivered',
    currency: 'INR',
    subtotalMinor: 6999900,
    shippingMinor: 0,
    totalMinor: 6999900,
    items: [
      {
        code: 'ELEC-SP-001',
        name: 'Smartphone',
        variantLabel: 'Titanium Silver · 256 GB',
        quantity: 1,
        unitPriceMinor: 6999900,
        thumbnailUrl: smartphoneThumb,
      },
    ],
    delivery: {
      recipientName: 'Rohan Sharma',
      maskedPhone: '+91 ••••• ••890',
      line1: '204, Indiranagar Terrace, 100 Feet Road',
      city: 'Bengaluru',
      state: 'Karnataka',
      pinCode: '560038',
      country: 'India',
    },
  },
  {
    reference: 'MV-2026-0142',
    placedAtIso: '2026-11-29T16:45:00Z',
    status: 'placed',
    currency: 'INR',
    subtotalMinor: 2999900,
    shippingMinor: 0,
    totalMinor: 2999900,
    items: [
      {
        code: 'ELEC-SW-001',
        name: 'Smartwatch',
        variantLabel: 'Obsidian · 44 mm',
        quantity: 1,
        unitPriceMinor: 2999900,
        thumbnailUrl: smartwatchThumb,
      },
    ],
    delivery: {
      recipientName: 'Ananya Sharma',
      maskedPhone: '+91 ••••• ••345',
      line1: '14B, Marine Crest Residences, Altamount Road',
      city: 'Mumbai',
      state: 'Maharashtra',
      pinCode: '400026',
      country: 'India',
    },
  },
  {
    reference: 'MV-2026-0118',
    placedAtIso: '2026-11-11T11:20:00Z',
    status: 'cancelled',
    currency: 'INR',
    subtotalMinor: 1299900,
    shippingMinor: 0,
    totalMinor: 1299900,
    items: [
      {
        code: 'ELEC-EB-001',
        name: 'Wireless Earbuds',
        variantLabel: 'Obsidian Case',
        quantity: 1,
        unitPriceMinor: 1299900,
        thumbnailUrl: earbudsThumb,
      },
    ],
    delivery: {
      recipientName: 'Ananya Sharma',
      maskedPhone: '+91 ••••• ••345',
      line1: '14B, Marine Crest Residences, Altamount Road',
      city: 'Mumbai',
      state: 'Maharashtra',
      pinCode: '400026',
      country: 'India',
    },
  },
] as const

export const SYNTHETIC_ADDRESSES: readonly SavedAddress[] = [
  {
    id: 'addr-synth-1',
    recipientName: 'Ananya Sharma',
    mobile: '9000012345',
    maskedMobile: '+91 ••••• ••345',
    pinCode: '400026',
    houseNumber: '14B',
    street: 'Marine Crest Residences, Altamount Road',
    locality: 'Cumballa Hill',
    landmark: 'Antilia Circle',
    city: 'Mumbai',
    state: 'Maharashtra',
    country: 'India',
    isDefault: true,
  },
  {
    id: 'addr-synth-2',
    recipientName: 'Rohan Sharma',
    mobile: '9000067890',
    maskedMobile: '+91 ••••• ••890',
    pinCode: '560038',
    houseNumber: '204',
    street: 'Indiranagar Terrace, 100 Feet Road',
    locality: 'Indiranagar',
    city: 'Bengaluru',
    state: 'Karnataka',
    country: 'India',
    isDefault: false,
  },
] as const

export const PREVIEW_PERSONAS: readonly PreviewPersona[] = [
  {
    id: 'default-email',
    label: 'Email Customer',
    customer: {
      id: '00000000-0000-4000-8000-000000000101',
      firstName: null,
      lastName: null,
      email: 'ananya.sharma@mallverse.invalid',
      emailVerification: 'unverified',
      maskedPhone: null,
      phoneVerification: 'unknown',
      hasPassword: true,
    },
    orders: SYNTHETIC_ORDERS,
    addresses: SYNTHETIC_ADDRESSES,
    shoppingSummary: { bagCount: 2, wishlistCount: 3 },
  },
  {
    id: 'phone-only',
    label: 'Phone-Only Customer',
    customer: {
      id: '00000000-0000-4000-8000-000000000102',
      firstName: null,
      lastName: null,
      email: null,
      emailVerification: 'unknown',
      maskedPhone: '+91 ••••• ••345',
      phoneVerification: 'verified',
      hasPassword: false,
    },
    orders: SYNTHETIC_ORDERS.slice(0, 2),
    addresses: SYNTHETIC_ADDRESSES.slice(0, 1),
    shoppingSummary: { bagCount: 1, wishlistCount: 0 },
  },
  {
    id: 'unknown-verification',
    label: 'Unknown Status',
    customer: {
      id: '00000000-0000-4000-8000-000000000103',
      firstName: null,
      lastName: null,
      email: 'patron@mallverse.invalid',
      emailVerification: 'unknown',
      maskedPhone: '+91 ••••• ••512',
      phoneVerification: 'unknown',
      hasPassword: undefined,
    },
    orders: SYNTHETIC_ORDERS.slice(0, 3),
    addresses: SYNTHETIC_ADDRESSES,
    shoppingSummary: { bagCount: 0, wishlistCount: 2 },
  },
  {
    id: 'empty-states',
    label: 'Empty History',
    customer: {
      id: '00000000-0000-4000-8000-000000000104',
      firstName: 'Ananya',
      lastName: 'Sharma',
      email: 'ananya@mallverse.invalid',
      emailVerification: 'verified',
      maskedPhone: '+91 ••••• ••345',
      phoneVerification: 'verified',
      hasPassword: true,
    },
    orders: [],
    addresses: [],
    shoppingSummary: { bagCount: 0, wishlistCount: 0 },
  },
] as const

export function resolveInitialPersona(search: string): PreviewPersonaId {
  const param = new URLSearchParams(search).get('persona')
  return PREVIEW_PERSONAS.find(item => item.id === param)?.id ?? 'default-email'
}

export function resolveInitialSection(search: string): AccountSection {
  const param = new URLSearchParams(search).get('section')
  if (param === 'profile' || param === 'orders' || param === 'addresses' || param === 'security') {
    return param
  }
  return 'overview'
}
