'use client'

import AIChatFloatingButton from '@/components/AIChatFloatingButton'

export default function DashboardLayout({
  children,
}: {
  children: React.ReactNode
}) {
  return (
    <>
      {children}
      <AIChatFloatingButton />
    </>
  )
}

