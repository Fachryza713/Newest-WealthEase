'use client'

import { PieChart, Pie, Cell, ResponsiveContainer, Tooltip } from 'recharts'

type DonutChartProps = {
  data: {
    name: string
    value: number
  }[]
  limit: number
  used: number
  remaining: number
}

const COLORS = ['#F97316', '#1F2937']

const formatCurrency = (value: number) =>
  new Intl.NumberFormat('id-ID', {
    style: 'currency',
    currency: 'IDR',
    maximumFractionDigits: 0,
  }).format(value || 0)

export default function DonutChart({ data, limit, used, remaining }: DonutChartProps) {
  if (!data?.length) {
    return (
      <div className="h-64 flex flex-col items-center justify-center text-sm text-gray-500 dark:text-gray-400">
        Budget belum diatur.
      </div>
    )
  }

  const percentage = limit > 0 ? Math.round((used / limit) * 100) : 0
  const CHART_COLORS = ['#F28C28', '#10B981', '#FFFFFF'] // Orange (Used), Green (Remaining), White (Limit)

  return (
    <div className="flex flex-col gap-6">
      <div className="relative h-[260px] w-full">
        <ResponsiveContainer width="100%" height="100%">
          <PieChart>
            <Pie
              data={data}
              dataKey="value"
              innerRadius={70}
              outerRadius={110}
              paddingAngle={2}
              stroke="none"
            >
              {data.map((entry, index) => (
                <Cell key={`donut-${entry.name}`} fill={CHART_COLORS[index % CHART_COLORS.length]} />
              ))}
            </Pie>
            <Tooltip formatter={(value, name) => [`${formatCurrency(Number(value))}`, name as string]} />
          </PieChart>
        </ResponsiveContainer>

        {/* Percentage Display */}
        <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
          <span className="text-4xl font-bold text-gray-900 dark:text-white">
            {percentage}%
          </span>
        </div>
      </div>

      <div className="flex justify-around text-sm text-gray-600 dark:text-gray-300">
        <div className="text-center">
          <p className="text-xs uppercase tracking-wide text-gray-500 mb-1">Terpakai</p>
          <p className="text-lg font-semibold text-[#F28C28]">{formatCurrency(used)}</p>
        </div>
        <div className="text-center">
          <p className="text-xs uppercase tracking-wide text-gray-500 mb-1">Limit</p>
          <p className="text-lg font-semibold text-gray-900 dark:text-white">{formatCurrency(limit)}</p>
        </div>
        <div className="text-center">
          <p className="text-xs uppercase tracking-wide text-gray-500 mb-1">Sisa</p>
          <p className="text-lg font-semibold text-emerald-500">{formatCurrency(remaining)}</p>
        </div>
      </div>
    </div>
  )
}


