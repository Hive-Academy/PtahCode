import { Injectable, inject } from '@angular/core';
import {
  ProvidersSettingsStateService,
  VSCodeService,
} from '@ptah-extension/core';
import {
  resolveCliLaneDefaultPair,
  type CliLaneDefaults,
  type CliType,
} from '@ptah-extension/shared';
import { SettingsSaveFeedbackService } from '../feedback/settings-save-feedback.service';

type Choice = NonNullable<CliLaneDefaults[CliType]>;

@Injectable()
export class CliLaneDefaultsStore {
  private readonly state = inject(ProvidersSettingsStateService);
  private readonly feedback = inject(SettingsSaveFeedbackService);
  private readonly vscode = inject(VSCodeService);

  private permission(cli: CliType, choice: Choice | null | undefined) {
    if (choice?.permission) return choice.permission;
    const detected = this.state.orchestration().data?.detectedClis;
    const manifest = detected?.find((item) =>
      cli === 'ptah-cli'
        ? !!item.ptahCliId
        : !item.ptahCliId && item.cli === (cli === 'codex-api' ? 'codex' : cli),
    )?.manifest;
    if (!manifest) return undefined;
    const pair = resolveCliLaneDefaultPair(manifest, choice ?? {});
    return 'permission' in pair ? pair.permission : undefined;
  }

  private codexEscalation(
    next: Choice | null,
    previous: Choice | null | undefined,
  ): boolean {
    const isAbsent = (
      row: Choice | null | undefined,
    ): row is null | undefined =>
      row === null ||
      row === undefined ||
      (row.permission === undefined && row.network === undefined);
    // Host agent:getConfig folds a non-default legacy codexSandboxMode into cliLaneDefaults.codex,
    // so an absent row represents the danger-full-access default while any saved row without
    // permission maps to workspace-write (auto-edit) in permission-fields.ts.
    const previousSandbox = isAbsent(previous)
      ? 'yolo'
      : previous.permission === 'yolo'
        ? 'yolo'
        : 'auto-edit';
    const targetSandbox = isAbsent(next)
      ? 'yolo'
      : next.permission === 'yolo'
        ? 'yolo'
        : 'auto-edit';
    return targetSandbox === 'yolo' && previousSandbox !== 'yolo';
  }

  private allowed(
    cli: CliType,
    next: Choice | null,
    previous: Choice | null | undefined = this.state.orchestration().data
      ?.cliLaneDefaults?.[cli],
  ): boolean {
    if (this.vscode.fullAutoAvailable) return true;
    const target = this.permission(cli, next);
    // An unknown inherited mode cannot safely be restored remotely.
    return (
      target !== undefined &&
      (target !== 'yolo' || this.permission(cli, previous) === 'yolo') &&
      (cli !== 'codex' || !this.codexEscalation(next, previous))
    );
  }

  async save(cli: CliType, name: string, choice: Choice): Promise<void> {
    const context = this.state.reviewContext();
    if (!context || this.feedback.saving() || !this.allowed(cli, choice))
      return;
    const previous = this.state.orchestration().data?.cliLaneDefaults?.[cli];
    const write = (value: Choice) => async () => {
      if (!this.allowed(cli, value)) return false;
      return this.state.saveSettings(
        { orchestration: { cliLaneDefaults: { [cli]: value } } },
        context,
      );
    };
    await this.feedback.save({
      label: `${name} lane default`,
      scope: 'global',
      write: write(choice),
      undo:
        previous && this.allowed(cli, previous, choice)
          ? write(previous)
          : null,
    });
  }

  async reset(cli: CliType, name: string): Promise<void> {
    const context = this.state.reviewContext();
    const previous = this.state.orchestration().data?.cliLaneDefaults?.[cli];
    if (
      !context ||
      !previous ||
      this.feedback.saving() ||
      !this.allowed(cli, null)
    )
      return;
    await this.feedback.save({
      label: `${name} lane default`,
      scope: 'global',
      write: async () => {
        if (!this.allowed(cli, null)) return false;
        return this.state.saveSettings(
          { orchestration: { cliLaneDefaults: { [cli]: null } } },
          context,
        );
      },
      undo: this.allowed(cli, previous, null)
        ? async () => {
            if (!this.allowed(cli, previous)) return false;
            return this.state.saveSettings(
              { orchestration: { cliLaneDefaults: { [cli]: previous } } },
              context,
            );
          }
        : null,
    });
  }
}
