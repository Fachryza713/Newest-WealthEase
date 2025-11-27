'use client'

import { useEffect, useRef } from 'react'

export interface BillData {
  id?: string
  billName: string
  amount: number
  dueDate: string
  category: string
  description: string
  completed?: boolean
}

export interface ChatMessage {
  id: string
  message: string
  role: 'user' | 'assistant'
  bill_data?: BillData | BillData[] | null
  created_at?: string
}

interface AIChatBillWindowProps {
  messages: ChatMessage[]
  isLoading?: boolean
}

export default function AIChatBillWindow({ messages, isLoading }: AIChatBillWindowProps) {
  const messagesEndRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    // Auto scroll to bottom when new message arrives
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' })
  }, [messages])

  const formatDate = (dateString: string) => {
    return new Date(dateString).toLocaleDateString('id-ID', {
      day: 'numeric',
      month: 'long',
      year: 'numeric'
    })
  }

  const getCategoryLabel = (category: string) => {
    const labels: { [key: string]: string } = {
      utilities: 'Utilities',
      subscription: 'Subscription',
      rent: 'Rent',
      food: 'Food',
      others: 'Others'
    }
    return labels[category] || category
  }

  return (
    <div className="flex-1 overflow-y-auto p-4 space-y-4 bg-white dark:bg-[#1E1E1E]">
      {messages.length === 0 && !isLoading && (
        <div className="flex items-center justify-center h-full text-gray-500 dark:text-gray-400">
          <div className="text-center">
            <p className="text-lg mb-2">👋 Halo! Saya AI Assistant untuk Smart Bill</p>
            <p className="text-sm">Saya bisa membantu Anda membuat Smart Bill melalui chat.</p>
            <p className="text-sm mt-2">Contoh: &quot;Tambahkan tagihan listrik 500 ribu tanggal 15 bulan depan&quot; atau &quot;Reminder Netflix 150 ribu setiap tanggal 1&quot;</p>
          </div>
        </div>
      )}

      {messages.map((msg) => {
        // Check if this message has bill data and trigger refresh if it's a new message
        // Note: In a real app we might want a more robust way to trigger this only once
        if (msg.bill_data && msg.role === 'assistant') {
          // Dispatch event to refresh dashboard
          if (typeof window !== 'undefined') {
            window.dispatchEvent(new Event('billCreated'));
            // Also dispatch a custom event for specific components if needed
            window.dispatchEvent(new CustomEvent('refreshData'));
          }
        }

        return (
          <div
            key={msg.id}
            className={`flex ${msg.role === 'user' ? 'justify-end' : 'justify-start'}`}
          >
            <div
              className={`max-w-[80%] rounded-lg px-4 py-2 ${msg.role === 'user'
                  ? 'bg-emerald-green text-white'
                  : 'bg-white dark:bg-[#2A2A2A] text-gray-900 dark:text-white border border-gray-200 dark:border-gray-700'
                }`}
            >
              <p className="text-sm whitespace-pre-wrap break-words">{msg.message}</p>

              {msg.bill_data && (
                <div className="mt-2 pt-2 border-t border-gray-200 dark:border-gray-700">
                  {Array.isArray(msg.bill_data) ? (
                    // Multiple bills
                    <div className="space-y-2">
                      <p className="text-xs font-semibold mb-2">
                        ✅ {msg.bill_data.length} Smart Bill dibuat:
                      </p>
                      {msg.bill_data.map((bill, index) => (
                        <div key={index} className="bg-gray-50 dark:bg-[#1A1A1A] rounded p-2 text-xs space-y-1">
                          <p className="font-semibold text-emerald-600 dark:text-emerald-400">
                            {index + 1}. {bill.billName}
                          </p>
                          <p>
                            <span className="font-medium">Jumlah:</span>{' '}
                            Rp {bill.amount.toLocaleString('id-ID')}
                          </p>
                          <p>
                            <span className="font-medium">Jatuh Tempo:</span>{' '}
                            {formatDate(bill.dueDate)}
                          </p>
                          <p>
                            <span className="font-medium">Kategori:</span>{' '}
                            {getCategoryLabel(bill.category)}
                          </p>
                          <p>
                            <span className="font-medium">Deskripsi:</span>{' '}
                            {bill.description}
                          </p>
                        </div>
                      ))}
                    </div>
                  ) : (
                    // Single bill
                    <div className="text-xs space-y-1">
                      <p className="text-xs font-semibold mb-1">✅ Smart Bill dibuat:</p>
                      <p>
                        <span className="font-medium">Nama:</span>{' '}
                        {msg.bill_data.billName}
                      </p>
                      <p>
                        <span className="font-medium">Jumlah:</span>{' '}
                        Rp {msg.bill_data.amount.toLocaleString('id-ID')}
                      </p>
                      <p>
                        <span className="font-medium">Jatuh Tempo:</span>{' '}
                        {formatDate(msg.bill_data.dueDate)}
                      </p>
                      <p>
                        <span className="font-medium">Kategori:</span>{' '}
                        {getCategoryLabel(msg.bill_data.category)}
                      </p>
                      <p>
                        <span className="font-medium">Deskripsi:</span>{' '}
                        {msg.bill_data.description}
                      </p>
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        )
      })}

      {isLoading && (
        <div className="flex justify-start">
          <div className="bg-white dark:bg-[#2A2A2A] text-gray-900 dark:text-white border border-gray-200 dark:border-gray-700 rounded-lg px-4 py-2">
            <div className="flex items-center space-x-2">
              <div className="flex space-x-1">
                <div className="w-2 h-2 bg-gray-400 rounded-full animate-bounce" style={{ animationDelay: '0ms' }}></div>
                <div className="w-2 h-2 bg-gray-400 rounded-full animate-bounce" style={{ animationDelay: '150ms' }}></div>
                <div className="w-2 h-2 bg-gray-400 rounded-full animate-bounce" style={{ animationDelay: '300ms' }}></div>
              </div>
              <span className="text-sm text-gray-500 dark:text-gray-400">AI sedang mengetik...</span>
            </div>
          </div>
        </div>
      )}

      <div ref={messagesEndRef} />
    </div>
  )
}

