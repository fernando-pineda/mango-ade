import { motion, type Variants } from "motion/react"

import {
  getVariants,
  useAnimateIconContext,
  IconWrapper,
  type IconProps,
} from "@animate-ui/react/icons"

const phoneAnimations = {
  default: {
    group: {
      initial: { rotate: 0, transition: { duration: 0.25, ease: "easeInOut" } },
      animate: { rotate: [0, -12, 12, -8, 0], transition: { duration: 0.5, ease: "easeInOut" } },
    },
  } satisfies Record<string, Variants>,
} as const

type PhoneProps = IconProps<keyof typeof phoneAnimations>

function PhoneSvg({ size, ...props }: PhoneProps) {
  const { controls } = useAnimateIconContext()
  const variants = getVariants(phoneAnimations)

  return (
    <motion.svg
      xmlns="http://www.w3.org/2000/svg"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      variants={variants.group}
      initial="initial"
      animate={controls}
      {...props}
    >
      <path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7A2 2 0 0 1 22 16.92z" />
    </motion.svg>
  )
}

export function PhoneIcon(props: PhoneProps) {
  return <IconWrapper icon={PhoneSvg} {...props} />
}

const pulseAnimations = {
  default: {
    group: {
      initial: { scale: 1, transition: { duration: 0.2, ease: "easeInOut" } },
      animate: { scale: [1, 0.92, 1], transition: { duration: 0.35, ease: "easeInOut" } },
    },
  } satisfies Record<string, Variants>,
} as const

type PulseIconProps = IconProps<keyof typeof pulseAnimations>

function PhoneOffSvg({ size, ...props }: PulseIconProps) {
  const { controls } = useAnimateIconContext()
  const variants = getVariants(pulseAnimations)

  return (
    <motion.svg
      xmlns="http://www.w3.org/2000/svg"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      variants={variants.group}
      initial="initial"
      animate={controls}
      {...props}
    >
      <path d="M10.68 13.31a16 16 0 0 0 3.41 2.6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7 2 2 0 0 1 1.72 2v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.42 19.42 0 0 1-3.33-2.67m-2.67-3.34a19.79 19.79 0 0 1-3.07-8.63A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91" />
      <line x1={22} x2={2} y1={2} y2={22} />
    </motion.svg>
  )
}

export function PhoneOffIcon(props: PulseIconProps) {
  return <IconWrapper icon={PhoneOffSvg} {...props} />
}

function MicOffSvg({ size, ...props }: PulseIconProps) {
  const { controls } = useAnimateIconContext()
  const variants = getVariants(pulseAnimations)

  return (
    <motion.svg
      xmlns="http://www.w3.org/2000/svg"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      variants={variants.group}
      initial="initial"
      animate={controls}
      {...props}
    >
      <line x1={2} x2={22} y1={2} y2={22} />
      <path d="M18.89 13.23A7.12 7.12 0 0 0 19 12v-2" />
      <path d="M5 10v2a7 7 0 0 0 12 5" />
      <path d="M15 9.34V5a3 3 0 0 0-5.68-1.33" />
      <path d="M9 9v3a3 3 0 0 0 5.12 2.12" />
      <line x1={12} x2={12} y1={19} y2={22} />
    </motion.svg>
  )
}

export function MicOffIcon(props: PulseIconProps) {
  return <IconWrapper icon={MicOffSvg} {...props} />
}

const volumeAnimations = {
  default: {
    wave: {
      initial: { opacity: 1, transition: { duration: 0.25, ease: "easeInOut" } },
      animate: { opacity: [0.4, 1, 0.4], transition: { duration: 0.6, ease: "easeInOut" } },
    },
  } satisfies Record<string, Variants>,
} as const

type Volume2Props = IconProps<keyof typeof volumeAnimations>

function Volume2Svg({ size, ...props }: Volume2Props) {
  const { controls } = useAnimateIconContext()
  const variants = getVariants(volumeAnimations)

  return (
    <motion.svg
      xmlns="http://www.w3.org/2000/svg"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      {...props}
    >
      <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" />
      <motion.path d="M15.54 8.46a5 5 0 0 1 0 7.07" variants={variants.wave} initial="initial" animate={controls} />
      <motion.path d="M19.07 4.93a10 10 0 0 1 0 14.14" variants={variants.wave} initial="initial" animate={controls} />
    </motion.svg>
  )
}

export function Volume2Icon(props: Volume2Props) {
  return <IconWrapper icon={Volume2Svg} {...props} />
}
