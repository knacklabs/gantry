// forge-ui-ignore bold-text: Keep the existing label weight consistent with the employee name.
import { useQuery } from '@tanstack/react-query';

import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '../../../ui/primitives/select';
import { agentModelsQuery } from '../agents-queries';

const DEPLOYMENT_DEFAULT_MODEL = '__deployment_default__';

export function AgentModelSelect({
  disabled = false,
  value,
  onValueChange,
}: {
  disabled?: boolean;
  value: string | null;
  onValueChange: (value: string | null) => void;
}) {
  const models = useQuery(agentModelsQuery);
  return (
    <label className="grid content-start gap-1.5 text-xs font-semibold text-text">
      Model
      <Select
        disabled={disabled}
        value={value ?? DEPLOYMENT_DEFAULT_MODEL}
        onValueChange={(next) =>
          onValueChange(next === DEPLOYMENT_DEFAULT_MODEL ? null : next)
        }
      >
        <SelectTrigger
          aria-label="Model"
          className="w-full data-[size=default]:h-9 rounded-md border-border-strong bg-surface px-3 text-[13px] text-text"
        >
          <SelectValue />
        </SelectTrigger>
        <SelectContent position="popper">
          <SelectItem value={DEPLOYMENT_DEFAULT_MODEL}>
            Use deployment default
          </SelectItem>
          {(models.data?.models ?? []).map((model) => (
            <SelectItem key={model.alias} value={model.alias}>
              {model.displayName} ({model.providerLabel})
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </label>
  );
}
