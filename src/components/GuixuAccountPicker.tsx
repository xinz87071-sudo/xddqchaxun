import { useEffect, useMemo, useRef, useState } from 'react'
import { Check, ChevronDown, Search, UserRound, X } from 'lucide-react'
import { filterGuixuAccounts, guixuMountainRange, type GuixuAccountOption } from '../localData/guixu'
import '../styles/guixuAccountPicker.css'

function accountName(account: GuixuAccountOption) {
  return account.mountainName?.trim() || account.crossRegion?.label || account.crossServerName?.trim() || '山头未标注'
}

function accountMask(account: GuixuAccountOption) {
  return account.maskedAccount?.trim() || '账号未标注'
}

interface PickerProps {
  accounts: GuixuAccountOption[]
  value: string
  disabled: boolean
  onChange: (id: string) => void
}

export function GuixuAccountPicker({ accounts, value, disabled, onChange }: PickerProps) {
  const [open, setOpen] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  const available = useMemo(() => accounts.filter(row => row.ready), [accounts])
  const selected = available.find(row => row.accountId === value)
  const range = selected && guixuMountainRange(selected)

  function close() {
    setOpen(false)
    trigger.current?.focus()
  }

  return <>
    <button type="button" ref={trigger} className="guixu-account-trigger" aria-haspopup="dialog"
      aria-expanded={open} disabled={disabled || !available.length} onClick={() => setOpen(true)}>
      <UserRound size={16} aria-hidden="true" />
      {selected ? <span className="guixu-account-trigger__summary">
        <span><strong>{accountName(selected)}</strong> - {accountMask(selected)}</span>
        {range && <small>{range}</small>}
      </span> : <span>{disabled || available.length ? '选择采集账号' : '暂无可用账号'}</span>}
      {!!available.length && <span className="guixu-account-trigger__action">
        {selected && '更换账号'}<ChevronDown size={15} aria-hidden="true" />
      </span>}
    </button>
    {open && <AccountDialog accounts={available} selected={selected} disabled={disabled} onClose={close}
      onChange={onChange} />}
  </>
}

type DialogProps = Omit<PickerProps, 'value'> & { selected?: GuixuAccountOption; onClose: () => void }

function AccountDialog({ accounts, selected, disabled, onChange, onClose }: DialogProps) {
  const dialog = useRef<HTMLDialogElement>(null)
  const search = useRef<HTMLInputElement>(null)
  const [query, setQuery] = useState('')
  const rows = useMemo(() => filterGuixuAccounts(accounts, query), [accounts, query])

  useEffect(() => {
    const el = dialog.current!
    if (el.showModal) el.showModal()
    else el.setAttribute('open', '')
    search.current?.focus()
    return () => el.close?.()
  }, [])

  function dismiss() {
    dialog.current?.close?.()
    onClose()
  }

  return <dialog ref={dialog} className="guixu-picker" aria-labelledby="guixu-picker-title"
    onCancel={event => { event.preventDefault(); dismiss() }}
    onClick={event => { if (event.target === event.currentTarget) dismiss() }}>
    <div className="guixu-picker__body">
      <header className="guixu-picker__heading">
        <div>
          <span>归墟账号池</span>
          <h2 id="guixu-picker-title">选择采集账号</h2>
          {selected && <p>当前：{accountName(selected)} - {accountMask(selected)} <span>{guixuMountainRange(selected)}</span></p>}
        </div>
        <button type="button" className="guixu-picker__close" aria-label="关闭账号选择" onClick={dismiss}>
          <X size={18} aria-hidden="true" />
        </button>
      </header>
      <div className="guixu-picker__tools">
        <label className="guixu-picker__search">
          <Search size={15} aria-hidden="true" />
          <input ref={search} type="search" aria-label="搜索归墟采集账号" placeholder="搜索山头编号、名称或账号"
            value={query} onChange={event => setQuery(event.target.value)} />
        </label>
        <span role="status">{query.trim() ? `匹配 ${rows.length} / ${accounts.length}` : `${accounts.length} 个可用账号`}</span>
      </div>
      <div className="guixu-picker__list" key={query}>
        {rows.map(account => {
          const chosen = account.accountId === selected?.accountId
          const name = accountName(account)
          const region = account.crossRegion?.label || account.crossServerName?.trim()
          const title = region || name
          const details = [guixuMountainRange(account), name !== title && name].filter(Boolean).join(' · ')
          return <button type="button" className="guixu-picker__row" key={account.accountId} aria-pressed={chosen}
            disabled={disabled} onClick={() => { onChange(account.accountId); dismiss() }}>
            <span className="guixu-picker__identity">
              <strong>{title}</strong>
              {details && <small>{details}</small>}
            </span>
            <span className="guixu-picker__account">
              {accountMask(account)}
              <small>{chosen ? <><Check size={13} aria-hidden="true" />已选</> : '选择 ＋'}</small>
            </span>
          </button>
        })}
        {!rows.length && <p className="guixu-picker__empty">{accounts.length ? '没有匹配的账号，试试其他山头或账号' : '暂无可用账号'}</p>}
      </div>
    </div>
  </dialog>
}
