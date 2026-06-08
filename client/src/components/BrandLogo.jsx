import React from 'react'

export default function BrandLogo({ size = 32, variant = 'primary' }) {
  const color = variant === 'light' ? '#ffffff' : 'var(--primary, #4f46e5)'

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 64 64"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
      style={{ display: 'block', flexShrink: 0 }}
    >
      <path
        d="M32 7L52 15V29C52 42.5 43.7 53.1 32 58C20.3 53.1 12 42.5 12 29V15L32 7Z"
        fill="none"
        stroke={color}
        strokeWidth="5"
        strokeLinejoin="round"
      />
      <path
        d="M24 32L30 38L42 24"
        fill="none"
        stroke={color}
        strokeWidth="5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}
