import { useState, type ReactNode } from "react"

import { cn } from "@/lib/utils"

type BrandMark = (size: number) => ReactNode

function svgProps(size: number) {
  return {
    width: size,
    height: size,
    viewBox: "0 0 24 24",
    fill: "none",
    "aria-hidden": true as const,
  }
}

const BRAND_MARKS: Record<string, BrandMark> = {
  github: (size) => (
    <svg {...svgProps(size)} fill="currentColor" className="text-foreground">
      <path
        clipRule="evenodd"
        d="M12 2C6.477 2 2 6.484 2 12.017c0 4.425 2.865 8.18 6.839 9.504.5.092.682-.217.682-.483 0-.237-.008-.868-.013-1.703-2.782.605-3.369-1.343-3.369-1.343-.454-1.158-1.11-1.466-1.11-1.466-.908-.62.069-.608.069-.608 1.003.07 1.53 1.032 1.53 1.032.892 1.53 2.341 1.088 2.91.832.092-.647.35-1.088.636-1.338-2.22-.253-4.555-1.113-4.555-4.951 0-1.093.39-1.988 1.029-2.688-.103-.253-.446-1.272.098-2.65 0 0 .84-.27 2.75 1.026A9.564 9.564 0 0 1 12 6.844a9.59 9.59 0 0 1 2.504.337c1.909-1.296 2.747-1.027 2.747-1.027.546 1.379.202 2.398.1 2.651.64.7 1.028 1.595 1.028 2.688 0 3.848-2.339 4.695-4.566 4.943.359.309.678.92.678 1.855 0 1.338-.012 2.419-.012 2.747 0 .268.18.58.688.482A10.02 10.02 0 0 0 22 12.017C22 6.484 17.522 2 12 2Z"
        fillRule="evenodd"
      />
    </svg>
  ),
  slack: (size) => (
    <svg {...svgProps(size)}>
      <path d="M6 15a2 2 0 1 1-2-2h2v2Zm1 0a2 2 0 1 1 4 0v5a2 2 0 1 1-4 0v-5Z" fill="#E01E5A" />
      <path d="M9 6a2 2 0 1 1 2-2v2H9Zm0 1a2 2 0 1 1 0 4H4a2 2 0 1 1 0-4h5Z" fill="#36C5F0" />
      <path d="M18 9a2 2 0 1 1 2 2h-2V9Zm-1 0a2 2 0 1 1-4 0V4a2 2 0 1 1 4 0v5Z" fill="#2EB67D" />
      <path d="M15 18a2 2 0 1 1-2 2v-2h2Zm0-1a2 2 0 1 1 0-4h5a2 2 0 1 1 0 4h-5Z" fill="#ECB22E" />
    </svg>
  ),
  linear: (size) => (
    <svg {...svgProps(size)} fill="#5E6AD2">
      <path d="M3.17 13.72a9 9 0 0 0 7.11 7.11l-7.11-7.11Zm-.67-2.6 10.38 10.38c.67-.08 1.32-.24 1.94-.46L2.96 9.18c-.22.62-.38 1.27-.46 1.94Zm1.16-3.71 12.93 12.93c.5-.29.97-.63 1.4-1.01L4.67 6.01c-.38.43-.72.9-1.01 1.4Zm2.03-2.46 13.36 13.36A9 9 0 0 0 5.69 4.95Z" />
    </svg>
  ),
  notion: (size) => (
    <svg {...svgProps(size)} fill="currentColor" className="text-foreground">
      <path d="M4.5 4.2 15.8 3.3c1-.08 1.25.25 1.85.68l2.55 1.8c.42.3.55.38.55.72v12.8c0 .8-.28 1.28-1.28 1.35L6.5 21.4c-.75.05-1.1-.08-1.5-.58L3.3 18.6c-.42-.55-.58-.95-.58-1.45V5.4c0-.65.28-1.12 1.78-1.2Zm2.3 3.1v11.1l11.5-.68V6.6l-11.5.7Zm2.2 2h2.2l4 6.1V9.3h1.8v8.4h-2l-4.2-6.3v6.3H9V9.3Z" />
    </svg>
  ),
  gmail: (size) => (
    <svg {...svgProps(size)}>
      <path d="M3 7.5v9A1.5 1.5 0 0 0 4.5 18H6v-7.2L12 15l6-4.2V18h1.5a1.5 1.5 0 0 0 1.5-1.5v-9A1.5 1.5 0 0 0 18.6 6.3L12 11 5.4 6.3A1.5 1.5 0 0 0 3 7.5Z" fill="#EA4335" />
      <path d="M3 7.5v9A1.5 1.5 0 0 0 4.5 18H6v-7.2L3 8.7V7.5Z" fill="#4285F4" />
      <path d="M21 7.5v9a1.5 1.5 0 0 1-1.5 1.5H18v-7.2l3-2.1V7.5Z" fill="#34A853" />
      <path d="M18 10.8 21 8.7V7.5A1.5 1.5 0 0 0 18.6 6.3L18 6.7v4.1Z" fill="#FBBC05" />
    </svg>
  ),
  googlecalendar: (size) => (
    <svg {...svgProps(size)}>
      <rect height="16" rx="2.5" width="16" x="4" y="4" fill="#4285F4" />
      <rect height="9" rx="1" width="10" x="7" y="8" fill="#ffffff" />
      <path d="M16 20h1.5A2.5 2.5 0 0 0 20 17.5V16h-4v4Z" fill="#EA4335" />
      <path d="M7 16h9v4H7v-4Z" fill="#34A853" />
      <path d="M16 8h4v8h-4V8Z" fill="#FBBC05" />
      <text fill="#4285F4" fontFamily="sans-serif" fontSize="6.5" fontWeight="700" textAnchor="middle" x="12" y="14.7">
        31
      </text>
    </svg>
  ),
  googledrive: (size) => (
    <svg {...svgProps(size)}>
      <path d="M8.6 4h6.8l6.1 10.6h-6.8L8.6 4Z" fill="#FBBC05" />
      <path d="M2.5 14.6 8.6 4l3.4 5.9L5.9 20.5 2.5 14.6Z" fill="#34A853" />
      <path d="M5.9 20.5 9.3 14.6h12.2l-3.4 5.9H5.9Z" fill="#4285F4" />
    </svg>
  ),
  googlesheets: (size) => (
    <svg {...svgProps(size)}>
      <path d="M6 3h8l4 4v14a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1Z" fill="#34A853" />
      <path d="M14 3v4h4l-4-4Z" fill="#188038" />
      <path d="M8 11h8v7H8v-7Zm1.5 1.5v1.5H11v-1.5H9.5Zm3 0v1.5h2v-1.5h-2Zm-3 3V17H11v-1.5H9.5Zm3 0V17h2v-1.5h-2Z" fill="#ffffff" />
    </svg>
  ),
  googledocs: (size) => (
    <svg {...svgProps(size)}>
      <path d="M6 3h8l4 4v14a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1Z" fill="#4285F4" />
      <path d="M14 3v4h4l-4-4Z" fill="#1967D2" />
      <path d="M8 11h8v1.5H8V11Zm0 3h8v1.5H8V14Zm0 3h5.5v1.5H8V17Z" fill="#ffffff" />
    </svg>
  ),
  jira: (size) => (
    <svg {...svgProps(size)}>
      <path d="M11.6 3.5 4 11.1a.9.9 0 0 0 0 1.3l4.6 4.6 7.6-7.6-4.6-5.9Z" fill="#2684FF" />
      <path d="m12.4 20.5 7.6-7.6a.9.9 0 0 0 0-1.3l-4.6-4.6-7.6 7.6 4.6 5.9Z" fill="#0052CC" />
    </svg>
  ),
  discord: (size) => (
    <svg {...svgProps(size)} fill="#5865F2">
      <path d="M19.3 5.3a15.3 15.3 0 0 0-3.8-1.2l-.5 1a14 14 0 0 0-6 0l-.5-1a15.3 15.3 0 0 0-3.8 1.2C2.3 8.9 1.7 12.4 2 15.9a15.4 15.4 0 0 0 4.6 2.3l1-1.6a9.8 9.8 0 0 1-1.6-.8l.4-.3a11 11 0 0 0 9.2 0l.4.3c-.5.3-1 .6-1.6.8l1 1.6a15.4 15.4 0 0 0 4.6-2.3c.4-4-.6-7.5-2.7-10.6ZM9.3 13.8c-.9 0-1.6-.8-1.6-1.8s.7-1.8 1.6-1.8 1.6.8 1.6 1.8-.7 1.8-1.6 1.8Zm5.4 0c-.9 0-1.6-.8-1.6-1.8s.7-1.8 1.6-1.8 1.6.8 1.6 1.8-.7 1.8-1.6 1.8Z" />
    </svg>
  ),
  figma: (size) => (
    <svg {...svgProps(size)}>
      <path d="M9 3h3v6H9a3 3 0 1 1 0-6Z" fill="#F24E1E" />
      <path d="M12 3h3a3 3 0 1 1 0 6h-3V3Z" fill="#FF7262" />
      <path d="M12 12a3 3 0 1 1 6 0 3 3 0 0 1-6 0Z" fill="#1ABCFE" />
      <path d="M6 12a3 3 0 0 1 3-3h3v6H9a3 3 0 0 1-3-3Z" fill="#A259FF" />
      <path d="M6 18a3 3 0 0 1 3-3h3v3a3 3 0 1 1-6 0Z" fill="#0ACF83" />
    </svg>
  ),
  stripe: (size) => (
    <svg {...svgProps(size)}>
      <rect height="18" rx="4" width="18" x="3" y="3" fill="#635BFF" />
      <path
        d="M11.6 9.6c0-.7.6-1 1.4-1 1.2 0 2.5.4 3.4 1V6.8c-1-.4-2.1-.7-3.4-.7-2.6 0-4.4 1.4-4.4 3.6 0 3.5 4.8 2.9 4.8 4.4 0 .8-.7 1.1-1.6 1.1-1.4 0-2.9-.6-3.9-1.3v2.9c1.2.5 2.5.8 3.9.8 2.7 0 4.6-1.3 4.6-3.6 0-3.7-4.8-3.1-4.8-4.4Z"
        fill="#ffffff"
      />
    </svg>
  ),
  supabase: (size) => (
    <svg {...svgProps(size)}>
      <path d="M13.3 21.1c-.5.6-1.5.3-1.5-.5v-6.9h7.8c1 0 1.5 1.1.9 1.9l-7.2 5.5Z" fill="#3ECF8E" />
      <path d="M10.7 2.9c.5-.6 1.5-.3 1.5.5v6.9H4.4c-1 0-1.5-1.1-.9-1.9l7.2-5.5Z" fill="#24B47E" />
    </svg>
  ),
  vercel: (size) => (
    <svg {...svgProps(size)} fill="currentColor" className="text-foreground">
      <path d="M12 4 21 20H3L12 4Z" />
    </svg>
  ),
  postgres: (size) => (
    <svg {...svgProps(size)}>
      <ellipse cx="12" cy="6.5" rx="7" ry="3" fill="#336791" />
      <path d="M5 6.5v5c0 1.7 3.1 3 7 3s7-1.3 7-3v-5c0 1.7-3.1 3-7 3s-7-1.3-7-3Z" fill="#4B8BBE" />
      <path d="M5 12v5c0 1.7 3.1 3 7 3s7-1.3 7-3v-5c0 1.7-3.1 3-7 3s-7-1.3-7-3Z" fill="#336791" />
    </svg>
  ),
  sentry: (size) => (
    <svg {...svgProps(size)} fill="#7553FF">
      <path d="M13.1 4.1a1.3 1.3 0 0 0-2.2 0L8.1 9a9.5 9.5 0 0 1 6.7 8.4h-2A7.5 7.5 0 0 0 7.1 10.7L5.6 13.3a5.1 5.1 0 0 1 4.1 4.1H7.7a3.1 3.1 0 0 0-2.1-2.5L4 17.7a1.3 1.3 0 0 0 1.1 2h4.6v-.5a4.6 4.6 0 0 0-1.8-3.6l.8-1.4a6.6 6.6 0 0 1 3.7 5.5h5.5a1.3 1.3 0 0 0 1.1-2L13.1 4.1Z" />
    </svg>
  ),
  hubspot: (size) => (
    <svg {...svgProps(size)} fill="#FF7A59">
      <circle cx="15" cy="12" r="3.4" stroke="#FF7A59" strokeWidth="2.2" fill="none" />
      <circle cx="15" cy="5" r="1.8" />
      <circle cx="15" cy="19" r="1.8" />
      <circle cx="7.5" cy="12" r="2.2" />
      <path d="M15 6.8v1.8M15 15.4v1.8M9.7 12h1.9" stroke="#FF7A59" strokeWidth="1.8" />
    </svg>
  ),
  salesforce: (size) => (
    <svg {...svgProps(size)} fill="#00A1E0">
      <path d="M9.7 6.5a4.3 4.3 0 0 1 7.6 1.5 3.6 3.6 0 0 1 1.4 6.9c-.4.2-.9.3-1.4.3H7.4a3.6 3.6 0 0 1-.8-7.1 4.2 4.2 0 0 1 3.1-1.6Z" />
    </svg>
  ),
  airtable: (size) => (
    <svg {...svgProps(size)}>
      <path d="m11.5 4.2-7.3 3c-.5.2-.5.9 0 1.1l7.3 3c.3.1.7.1 1 0l7.3-3c.5-.2.5-.9 0-1.1l-7.3-3a1.4 1.4 0 0 0-1 0Z" fill="#FCB400" />
      <path d="M12.6 12.6v6.8c0 .5.6.9 1.1.7l6.6-2.7c.4-.2.7-.5.7-1v-6.8c0-.5-.6-.9-1.1-.7l-6.6 2.7c-.4.2-.7.5-.7 1Z" fill="#18BFFF" />
      <path d="M11.4 12.7 4.1 9.7c-.5-.2-1.1.2-1.1.7v6.3c0 .4.3.8.7 1l7.3 2.9c.5.2 1.1-.2 1.1-.7v-6.2c0-.4-.3-.8-.7-1Z" fill="#F82B60" />
    </svg>
  ),
  trello: (size) => (
    <svg {...svgProps(size)}>
      <rect height="18" rx="3" width="18" x="3" y="3" fill="#0079BF" />
      <rect height="10" rx="1.2" width="5" x="6" y="6" fill="#ffffff" />
      <rect height="6.5" rx="1.2" width="5" x="13" y="6" fill="#ffffff" />
    </svg>
  ),
  asana: (size) => (
    <svg {...svgProps(size)} fill="#F06A6A">
      <circle cx="12" cy="7" r="3.4" />
      <circle cx="7" cy="15.8" r="3.4" />
      <circle cx="17" cy="15.8" r="3.4" />
    </svg>
  ),
  dropbox: (size) => (
    <svg {...svgProps(size)} fill="#0061FF">
      <path d="M7.5 4 2.5 7.3l5 3.2 4.5-3.2L7.5 4Zm9 0L12 7.3l4.5 3.2 5-3.2L16.5 4ZM2.5 13.7l5 3.3 4.5-3.3-4.5-3.2-5 3.2Zm14-3.2L12 13.7l4.5 3.3 5-3.3-5-3.2ZM7.5 18l4.5 3 4.5-3-4.5-3-4.5 3Z" />
    </svg>
  ),
  twitter: (size) => (
    <svg {...svgProps(size)} fill="currentColor" className="text-foreground">
      <path d="M17.8 4h2.8l-6.1 7 7.2 9h-5.6l-4.4-5.7L6.7 20H3.9l6.5-7.4L3.5 4h5.8l4 5.2L17.8 4Zm-1 14.4h1.5L8.4 5.5H6.8l10 12.9Z" />
    </svg>
  ),
  zoom: (size) => (
    <svg {...svgProps(size)}>
      <rect height="18" rx="4" width="18" x="3" y="3" fill="#2D8CFF" />
      <rect height="7" rx="1.5" width="8.5" x="5.8" y="8.5" fill="#ffffff" />
      <path d="M15.3 10.6 18.4 8.7v6.6l-3.1-1.9v-2.8Z" fill="#ffffff" />
    </svg>
  ),
  shopify: (size) => (
    <svg {...svgProps(size)}>
      <path d="M17.8 6.4c-.1-.2-.3-.3-.5-.3h-1.6a3.7 3.7 0 0 0-3.6-3.1 3.5 3.5 0 0 0-2.7 1.3 4.2 4.2 0 0 0-.9 1.8H6.8c-.2 0-.4.1-.5.3L4.8 19.2c0 .3.2.6.5.6l9.9 1.2 4.1-1.1L17.8 6.4Z" fill="#95BF47" />
      <path d="M15.2 21 19.3 19.9 17.8 6.4h-2.6V21Z" fill="#5E8E3E" />
      <path d="M10.1 6.1c.2-1 .9-1.8 2-1.8s1.8.8 2 1.8h-4Z" fill="#ffffff" />
    </svg>
  ),
  confluence: (size) => (
    <svg {...svgProps(size)}>
      <path d="M4.2 15.6c-.3.5-.1 1.1.4 1.4l3.5 2.1c.5.3 1.1.1 1.4-.4 1.3-2.1 2.7-2.2 5.4-.9l3.1 1.5c.5.2 1.1 0 1.3-.5l1.1-2.5c.2-.5 0-1.1-.5-1.3l-3.1-1.5c-4.7-2.2-8.8-2.2-12.6 2.1Z" fill="#2684FF" />
      <path d="M19.8 8.4c.3-.5.1-1.1-.4-1.4l-3.5-2.1c-.5-.3-1.1-.1-1.4.4-1.3 2.1-2.7 2.2-5.4.9L6 4.7c-.5-.2-1.1 0-1.3.5L3.6 7.7c-.2.5 0 1.1.5 1.3l3.1 1.5c4.7 2.2 8.8 2.2 12.6-2.1Z" fill="#0052CC" />
    </svg>
  ),
  zendesk: (size) => (
    <svg {...svgProps(size)} fill="currentColor" className="text-foreground">
      <path d="M3 6h8.2L3 15.8V6Zm0 12a4.2 4.2 0 0 1 8.2 0H3Zm18 0h-8.2L21 8.2V18Zm0-12a4.2 4.2 0 0 1-8.2 0H21Z" />
    </svg>
  ),
  intercom: (size) => (
    <svg {...svgProps(size)}>
      <rect height="18" rx="4" width="18" x="3" y="3" fill="#286EFA" />
      <path d="M7.5 8v5M10.5 7v6.5M13.5 7v6.5M16.5 8v5" stroke="#ffffff" strokeLinecap="round" strokeWidth="1.5" />
      <path d="M7.5 15.6c1.5 1.2 3 1.7 4.5 1.7s3-.5 4.5-1.7" stroke="#ffffff" strokeLinecap="round" strokeWidth="1.5" />
    </svg>
  ),
  gitlab: (size) => (
    <svg {...svgProps(size)}>
      <path d="m12 20.5 3.4-10.3H8.6L12 20.5Z" fill="#E24329" />
      <path d="M12 20.5 8.6 10.2H3.8L12 20.5Z" fill="#FC6D26" />
      <path d="M3.8 10.2 2.7 13.6a.7.7 0 0 0 .3.8L12 20.5 3.8 10.2Z" fill="#FCA326" />
      <path d="M3.8 10.2h4.8L6.6 4a.4.4 0 0 0-.7 0l-2.1 6.2Z" fill="#E24329" />
      <path d="m12 20.5 3.4-10.3h4.8L12 20.5Z" fill="#FC6D26" />
      <path d="m20.2 10.2 1.1 3.4a.7.7 0 0 1-.3.8L12 20.5l8.2-10.3Z" fill="#FCA326" />
      <path d="M20.2 10.2h-4.8L17.4 4a.4.4 0 0 1 .7 0l2.1 6.2Z" fill="#E24329" />
    </svg>
  ),
  bitbucket: (size) => (
    <svg {...svgProps(size)} fill="#2684FF">
      <path d="M3.6 4.5a.8.8 0 0 0-.8.9l2.4 14.3a1 1 0 0 0 1 .8h11.7a.8.8 0 0 0 .8-.7l2.5-14.4a.8.8 0 0 0-.8-.9H3.6Zm10.5 10.3H9.9l-1-5.2h6.2l-1 5.2Z" />
    </svg>
  ),
  whatsapp: (size) => (
    <svg {...svgProps(size)}>
      <circle cx="12" cy="12" r="9" fill="#25D366" />
      <path
        d="M9.6 8.3c-.2-.5-.5-.5-.8-.5h-.7c-.3 0-.7.1-1 .5-.4.4-1.3 1.3-1.3 3.1s1.3 3.6 1.5 3.8c.2.2 2.6 4.1 6.4 5.5 3.1 1.2 3.8 1 4.5.9.7-.1 2.2-.9 2.5-1.8.3-.9.3-1.6.2-1.8-.1-.2-.4-.3-.8-.5l-2.1-1c-.4-.2-.7-.2-1 .2-.3.4-1 1.3-1.3 1.5-.2.3-.5.3-.9.1-1.3-.6-2.4-1.5-3.2-2.7-.2-.4-.2-.7 0-.9l.7-.8c.2-.2.3-.4.4-.7.1-.2 0-.5-.1-.7l-1-2.2Z"
        fill="#ffffff"
        transform="scale(0.68) translate(5.5 5.5)"
      />
    </svg>
  ),
  telegram: (size) => (
    <svg {...svgProps(size)}>
      <circle cx="12" cy="12" r="9" fill="#26A5E4" />
      <path d="m16.7 8.1-1.8 8.3c-.1.6-.5.7-1 .4l-2.7-2-1.3 1.3c-.1.1-.3.3-.6.3l.2-2.8 5.1-4.6c.2-.2 0-.3-.3-.1l-6.3 4-2.7-.8c-.6-.2-.6-.6.1-.9l10.5-4c.5-.2.9.1.8.9Z" fill="#ffffff" />
    </svg>
  ),
  spotify: (size) => (
    <svg {...svgProps(size)}>
      <circle cx="12" cy="12" r="9" fill="#1DB954" />
      <path d="M7.5 10.2c3-.8 6.5-.6 9.1.8M8.3 13.1c2.4-.6 5.2-.4 7.3.7M9.1 15.8c1.9-.4 4-.3 5.7.5" stroke="#111111" strokeLinecap="round" strokeWidth="1.5" />
    </svg>
  ),
  youtube: (size) => (
    <svg {...svgProps(size)}>
      <rect height="13" rx="3.5" width="18" x="3" y="5.5" fill="#FF0000" />
      <path d="M10.2 9.2 15.5 12l-5.3 2.8V9.2Z" fill="#ffffff" />
    </svg>
  ),
  linkedin: (size) => (
    <svg {...svgProps(size)}>
      <rect height="18" rx="3" width="18" x="3" y="3" fill="#0A66C2" />
      <path d="M7.4 10v7.2M7.4 7.2v.1M11 17.2V10m0 2.1c.5-1.3 1.7-2.1 3-2.1 1.7 0 2.6 1.1 2.6 3.1v4.1" stroke="#ffffff" strokeLinecap="round" strokeWidth="1.8" />
    </svg>
  ),
  reddit: (size) => (
    <svg {...svgProps(size)}>
      <circle cx="12" cy="12" r="9" fill="#FF4500" />
      <ellipse cx="12" cy="13.8" rx="5.2" ry="3.4" fill="#ffffff" />
      <circle cx="10.2" cy="13.5" r="0.9" fill="#FF4500" />
      <circle cx="13.8" cy="13.5" r="0.9" fill="#FF4500" />
      <path d="M12 10.4 13.3 7l2.5.6" stroke="#ffffff" strokeLinecap="round" strokeWidth="1.2" />
      <circle cx="16.3" cy="7.7" r="1" fill="#ffffff" />
    </svg>
  ),
  cloudflare: (size) => (
    <svg {...svgProps(size)} fill="#F38020">
      <path d="M16.5 16.5H6.2a3.2 3.2 0 0 1-.4-6.4 4.8 4.8 0 0 1 9.1-1 3.7 3.7 0 0 1 1.6 7.4Z" />
      <path d="M18.3 16.5h2.2a1.8 1.8 0 0 0 0-3.6h-1.8" fill="#FAAE40" />
    </svg>
  ),
  mongodb: (size) => (
    <svg {...svgProps(size)}>
      <path d="M12 3.2c-.3.5-4.8 4.7-4.8 9.7 0 3.7 2.5 6.4 4.3 7.5l.5 1.4.5-1.4c1.8-1.1 4.3-3.8 4.3-7.5 0-5-4.5-9.2-4.8-9.7Z" fill="#00ED64" />
      <path d="M12 3.2v17.2c1.8-1.1 4.3-3.8 4.3-7.5 0-5-4.5-9.2-4.8-9.7h.5Z" fill="#13AA52" />
    </svg>
  ),
  redis: (size) => (
    <svg {...svgProps(size)} fill="#DC382D">
      <path d="m12 5 8 3.5-8 3.5-8-3.5L12 5Zm-8 6.5L12 15l8-3.5v2.3L12 17.3l-8-3.5v-2.3Zm0 4L12 19l8-3.5v2.3L12 21.3l-8-3.5v-2.3Z" />
    </svg>
  ),
  datadog: (size) => (
    <svg {...svgProps(size)}>
      <rect height="18" rx="4" width="18" x="3" y="3" fill="#632CA6" />
      <path d="M8 9.2 10 7l2 1.6L14 7l2 2.2-.8 5.2L12 17l-3.2-2.6L8 9.2Z" fill="#ffffff" />
    </svg>
  ),
  pagerduty: (size) => (
    <svg {...svgProps(size)}>
      <rect height="18" rx="4" width="18" x="3" y="3" fill="#06AC38" />
      <path d="M8.5 7.5h4a3 3 0 0 1 0 6h-2v3.5h-2v-9.5Zm2 2v2h2a1 1 0 0 0 0-2h-2Z" fill="#ffffff" />
    </svg>
  ),
  twilio: (size) => (
    <svg {...svgProps(size)}>
      <circle cx="12" cy="12" r="8.5" stroke="#F22F46" strokeWidth="2.2" />
      <circle cx="9.6" cy="9.6" r="1.4" fill="#F22F46" />
      <circle cx="14.4" cy="9.6" r="1.4" fill="#F22F46" />
      <circle cx="9.6" cy="14.4" r="1.4" fill="#F22F46" />
      <circle cx="14.4" cy="14.4" r="1.4" fill="#F22F46" />
    </svg>
  ),
  calendly: (size) => (
    <svg {...svgProps(size)}>
      <circle cx="12" cy="12" r="8.5" stroke="#006BFF" strokeWidth="2.4" />
      <path d="M14.5 9.5a3.5 3.5 0 1 0 0 5" stroke="#006BFF" strokeLinecap="round" strokeWidth="2.2" />
    </svg>
  ),
  clickup: (size) => (
    <svg {...svgProps(size)}>
      <path d="M6.5 11.2 12 6.5l5.5 4.7-1.6 1.8L12 9.7 8.1 13l-1.6-1.8Z" fill="#7B68EE" />
      <path d="M6.5 15.2c1.4 1.6 3.3 2.5 5.5 2.5s4.1-.9 5.5-2.5l-1.7-1.5c-1 1.1-2.3 1.7-3.8 1.7s-2.8-.6-3.8-1.7l-1.7 1.5Z" fill="#49CCF9" />
    </svg>
  ),
  monday: (size) => (
    <svg {...svgProps(size)}>
      <path d="M6.2 16.8 9.4 9" stroke="#FF3D57" strokeLinecap="round" strokeWidth="2.8" />
      <path d="M11.6 16.8 14.8 9" stroke="#FFCB00" strokeLinecap="round" strokeWidth="2.8" />
      <circle cx="17.6" cy="16.2" r="1.8" fill="#00CA72" />
    </svg>
  ),
  mailchimp: (size) => (
    <svg {...svgProps(size)}>
      <circle cx="12" cy="12" r="9" fill="#FFE01B" />
      <circle cx="9.6" cy="10.8" r="1.1" fill="#241C15" />
      <circle cx="14.4" cy="10.8" r="1.1" fill="#241C15" />
      <path d="M9.2 14.5c.8 1 1.8 1.5 2.8 1.5s2-.5 2.8-1.5" stroke="#241C15" strokeLinecap="round" strokeWidth="1.4" />
    </svg>
  ),
  outlook: (size) => (
    <svg {...svgProps(size)}>
      <rect height="14" rx="2" width="16" x="4" y="5" fill="#0078D4" />
      <path d="m4.5 7 7.5 5 7.5-5" stroke="#ffffff" strokeWidth="1.5" />
    </svg>
  ),
  microsoftteams: (size) => (
    <svg {...svgProps(size)}>
      <rect height="12" rx="2" width="12" x="4" y="6" fill="#5059C9" />
      <circle cx="17.5" cy="8.5" r="2.2" fill="#7B83EB" />
      <path d="M15.5 11.5h3.5a1.5 1.5 0 0 1 1.5 1.5v3a2.5 2.5 0 0 1-2.5 2.5h-2.5v-7Z" fill="#7B83EB" />
      <path d="M7.5 9.8h5M10 9.8v5.4" stroke="#ffffff" strokeLinecap="round" strokeWidth="1.7" />
    </svg>
  ),
  docker: (size) => (
    <svg {...svgProps(size)} fill="#2496ED">
      <path d="M13 6h2v2h-2V6Zm-3 0h2v2h-2V6Zm0 3h2v2h-2V9Zm-3 0h2v2H7V9Zm6 0h2v2h-2V9Zm3 0h2v2h-2V9Zm-12 3h14.2c1.2-.5 2.1-.3 2.8.3-.4 1.3-1.4 2-2.7 2.2-.9 2.7-3.4 4.5-7 4.5-4.6 0-7.3-2.6-7.3-7Z" />
    </svg>
  ),
  posthog: (size) => (
    <svg {...svgProps(size)}>
      <path d="M4 17h3V11H4v6Z" fill="#1D4AFF" />
      <path d="M9 17h3V8H9v9Z" fill="#F54E00" />
      <path d="M14 17h3V5h-3v12Z" fill="#F9BD2B" />
      <path d="M19 17h1.5v-4H19v4Z" fill="currentColor" className="text-foreground" />
    </svg>
  ),
  snowflake: (size) => (
    <svg {...svgProps(size)} stroke="#29B5E8" strokeLinecap="round" strokeWidth="1.8">
      <path d="M12 4v16M4 12h16M6.3 6.3l11.4 11.4M17.7 6.3 6.3 17.7" />
    </svg>
  ),
}

const TOOLKIT_ALIASES: Record<string, string> = {
  gh: "github",
  x: "twitter",
  x_twitter: "twitter",
  google_calendar: "googlecalendar",
  gcal: "googlecalendar",
  google_drive: "googledrive",
  gdrive: "googledrive",
  google_sheets: "googlesheets",
  gsheets: "googlesheets",
  google_docs: "googledocs",
  gdocs: "googledocs",
  googlemail: "gmail",
  postgresql: "postgres",
  supabase_mcp: "supabase",
  ms_teams: "microsoftteams",
  teams: "microsoftteams",
  microsoft_teams: "microsoftteams",
  microsoft_outlook: "outlook",
  hubspot_crm: "hubspot",
  jira_software: "jira",
  monday_com: "monday",
}

function canonicalToolkitKey(toolkit: string): string {
  const normalized = toolkit
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
  return TOOLKIT_ALIASES[normalized] ?? normalized
}

function initialsFor(label: string, toolkit: string): string {
  const source = label.trim() !== "" ? label.trim() : toolkit.trim()
  const words = source.split(/[\s_-]+/).filter(Boolean)
  if (words.length >= 2) {
    return `${words[0]?.[0] ?? ""}${words[1]?.[0] ?? ""}`.toUpperCase()
  }
  return source.slice(0, 2).toUpperCase() || "M"
}

export function ProviderIcon({
  toolkit,
  label,
  logo,
  size = 20,
  className,
}: {
  toolkit: string
  label: string
  logo?: string | null
  size?: number
  className?: string
}) {
  const [failedLogo, setFailedLogo] = useState<string | null>(null)
  const key = canonicalToolkitKey(toolkit)
  const curated = BRAND_MARKS[key]
  const usableLogo =
    typeof logo === "string" && logo.trim() !== "" && failedLogo !== logo ? logo.trim() : null

  const frameStyle = { width: size, height: size }

  if (curated !== undefined) {
    return (
      <span
        className={cn(
          "inline-flex shrink-0 items-center justify-center rounded-md bg-muted/60 ring-1 ring-inset ring-border",
          className,
        )}
        data-icon-source="curated"
        data-provider-icon={key}
        style={frameStyle}
      >
        {curated(Math.max(12, size - 4))}
      </span>
    )
  }

  if (usableLogo !== null) {
    return (
      <span
        className={cn(
          "inline-flex shrink-0 items-center justify-center overflow-hidden rounded-md bg-white/[0.06] ring-1 ring-inset ring-border",
          className,
        )}
        data-icon-source="remote"
        data-provider-icon={key}
        style={frameStyle}
      >
        <img
          alt={label}
          className="size-full object-contain p-0.5"
          decoding="async"
          height={size}
          loading="lazy"
          src={usableLogo}
          width={size}
          onError={() => {
            setFailedLogo(usableLogo)
          }}
        />
      </span>
    )
  }

  return (
    <span
      aria-hidden="true"
      className={cn(
        "inline-flex shrink-0 items-center justify-center rounded-md bg-muted text-[9px] font-medium tracking-tight text-muted-foreground ring-1 ring-inset ring-border",
        className,
      )}
      data-icon-source="fallback"
      data-provider-icon={key}
      style={frameStyle}
    >
      {initialsFor(label, toolkit)}
    </span>
  )
}