import { useState } from 'react'

export default function HelloWidget() {
  const [count, setCount] = useState(0)

  return (
    <div className="flex items-center gap-2 bg-success/10 p-4 font-sans text-success">
      <span className="bg-orange-500 text-neutral-600 ring-neutral-350">{count}</span>
      <button className="font-mono" onClick={() => setCount(c => c + 1)}>
        +1
      </button>
    </div>
  )
}
