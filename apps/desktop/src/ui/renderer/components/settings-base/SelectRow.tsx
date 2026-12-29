import React from 'react';
import { SettingsRow } from './SettingsRow';
import { NxSelect } from '../NxSelect';

interface Option<V extends string> {
  value: V;
  label: React.ReactNode;
}

interface Props<V extends string> {
  title: React.ReactNode;
  desc?: React.ReactNode;
  value: V;
  onChange: (next: V) => void;
  options: Option<V>[];
  disabled?: boolean;
}

/* SelectRow — row + 自绘选择器 (NxSelect; 11-26 起不再用原生 <select>, 键盘 / a11y 由 NxSelect 负责) */
export function SelectRow<V extends string>({
  title, desc, value, onChange, options, disabled,
}: Props<V>) {
  return (
    <SettingsRow
      title={title}
      desc={desc}
      control={<NxSelect value={value} disabled={disabled} onChange={onChange} options={options} menuMinWidth={180} />}
    />
  );
}
