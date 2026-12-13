import React from 'react';
import { CheckCircle2, Circle, CircleSlash, Clock, type LucideIcon } from 'lucide-react';

export type WorkflowStageState = 'completed' | 'active' | 'pending' | 'blocked';

export interface WorkflowStage {
  id: string;
  label: string;
  /** Real record count backing this stage (never fabricated). */
  count: number;
  state: WorkflowStageState;
  /** Module view that shows the underlying records. */
  view: string;
  icon: LucideIcon;
}

interface WorkflowStepperProps {
  stages: WorkflowStage[];
  onNavigate: (view: string) => void;
}

const STATE_CHIP: Record<WorkflowStageState, { label: string; className: string }> = {
  completed: { label: 'Complete', className: 'stepper-chip is-complete' },
  active: { label: 'Active', className: 'stepper-chip is-active' },
  pending: { label: 'Pending', className: 'stepper-chip is-pending' },
  blocked: { label: 'Blocked', className: 'stepper-chip is-blocked' },
};

const STATE_ICON: Record<WorkflowStageState, LucideIcon> = {
  completed: CheckCircle2,
  active: Clock,
  pending: Circle,
  blocked: CircleSlash,
};

/**
 * Horizontal business-workflow stepper (Quote → Invoice → Production →
 * Delivery → Posted).
 *
 * Integrity rule (B2): a stage is only ever labelled "Complete" when its real
 * record count and state say so — the component never implies completion on its
 * own. Counts and states are computed by the caller from live records.
 */
export const WorkflowStepper: React.FC<WorkflowStepperProps> = ({ stages, onNavigate }) => {
  return (
    <section className="surface dashboard-panel stepper-panel" aria-label="Business workflow">
      <div className="dashboard-panel-header">
        <h2 className="section-title">Business Workflow</h2>
        <span className="dashboard-panel-meta">Live record counts</span>
      </div>

      <div className="dashboard-panel-body">
        <ol className="stepper">
          {stages.map((stage, index) => {
            const Icon = stage.icon;
            const StateIcon = STATE_ICON[stage.state];
            const chip = STATE_CHIP[stage.state];
            return (
              <li key={stage.id} className="stepper-item" data-state={stage.state}>
                <button
                  type="button"
                  className="stepper-node"
                  onClick={() => onNavigate(stage.view)}
                  title={`Open ${stage.label} records`}
                >
                  <span className="stepper-icon" aria-hidden="true">
                    <Icon className="h-4.5 w-4.5" strokeWidth={1.75} />
                  </span>
                  <span className="stepper-copy">
                    <span className="stepper-label">{stage.label}</span>
                    <span className="stepper-count tabular-nums">{stage.count}</span>
                  </span>
                  <span className={chip.className}>
                    <StateIcon className="h-3 w-3" aria-hidden="true" />
                    {chip.label}
                  </span>
                </button>
                {index < stages.length - 1 && <span className="stepper-connector" aria-hidden="true" />}
              </li>
            );
          })}
        </ol>
      </div>
    </section>
  );
};