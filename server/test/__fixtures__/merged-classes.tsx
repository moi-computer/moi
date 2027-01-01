import { twMerge } from 'tailwind-merge'

export default function MergedClasses() {
  return <div className={twMerge('table-row-group', 'w-[705px]')} />
}
