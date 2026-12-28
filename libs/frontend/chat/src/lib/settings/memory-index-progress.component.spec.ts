import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ClaudeRpcService } from '@ptah-extension/core';
import { createMockRpcService, rpcSuccess } from '@ptah-extension/core/testing';
import { VecEmbedderRecoveryService } from '@ptah-extension/memory-curator-ui/services';
import type { EmbedderStatusWire } from '@ptah-extension/shared';
import type { ReembedProgressWire } from '@ptah-extension/shared';
import { MemoryIndexProgressComponent } from './memory-index-progress.component';

const job: ReembedProgressWire = {
  jobId: 'local',
  generation: 1,
  sequence: 1,
  stage: 'preparing',
  memory: { done: 0, total: 0 },
  code: { done: 0, total: 0 },
};

function render(status: EmbedderStatusWire) {
  const rpc = createMockRpcService();
  rpc.call.mockResolvedValue(rpcSuccess({ status }));
  TestBed.configureTestingModule({
    imports: [MemoryIndexProgressComponent],
    providers: [
      { provide: ClaudeRpcService, useValue: rpc },
      {
        provide: VecEmbedderRecoveryService,
        useValue: { embedderStatus: signal(status) },
      },
    ],
  });
  const fixture = TestBed.createComponent(MemoryIndexProgressComponent);
  fixture.detectChanges();
  return { fixture, element: fixture.nativeElement as HTMLElement, rpc };
}

describe('MemoryIndexProgressComponent', () => {
  it('labels indeterminate counts until enumeration finishes', () => {
    const { element } = render({
      ready: false,
      downloading: false,
      reembed: job,
    });
    const bars = Array.from(element.querySelectorAll('progress'));
    expect(bars.map((bar) => bar.getAttribute('aria-label'))).toEqual([
      'Memory chunks',
      'Unique code blocks',
    ]);
    expect(bars.every((bar) => !bar.hasAttribute('value'))).toBe(true);
    expect(element.textContent).not.toContain('0 of 0');
    expect(
      element.querySelector('[aria-live="polite"]')?.textContent,
    ).toContain('Preparing');
  });

  it('shows separate progress, waiting reason and search fallback', () => {
    const { element } = render({
      ready: true,
      downloading: true,
      downloadTarget: 'reranker',
      progress: 0.42,
      reembed: {
        ...job,
        stage: 'waiting',
        reasonCode: 'low-disk',
        memory: { done: 3, total: 5 },
        code: { done: 5, total: 30 },
      },
    });
    const bars = Array.from(element.querySelectorAll('progress'));
    expect(bars.map((bar) => bar.value)).toEqual([0.42, 3, 5]);
    expect(bars[0].labels?.[0]?.textContent).toContain('Reranker download');
    expect(element.textContent).toContain('Free disk space');
    expect(element.textContent).toContain('Keyword search');
    expect(element.textContent).toContain('5 of 30');
  });

  it('retries with a native button and removes the error when the job resumes', async () => {
    const { element, fixture, rpc } = render({
      ready: true,
      downloading: false,
      reembed: { ...job, stage: 'failed' },
    });
    await fixture.whenStable();
    const button = element.querySelector('button');
    expect(button?.tabIndex).toBe(0);
    expect(button?.textContent).toContain('Retry');
    rpc.call.mockResolvedValueOnce(
      rpcSuccess({
        ok: true,
        status: {
          ready: true,
          downloading: false,
          reembed: { ...job, sequence: 2, stage: 'embedding' },
        },
      }),
    );
    button?.click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(rpc.call).toHaveBeenCalledWith(
      'embedder:retry',
      {},
      { timeout: 60000 },
    );
    expect(element.querySelector('button')).toBeNull();
    expect(element.textContent).toContain('Updating');
  });

  it('announces old-table retirement separately from a model download', () => {
    const { element } = render({
      ready: true,
      downloading: false,
      reembed: { ...job, stage: 'retiring' },
    });
    const announcement = element.querySelector('[aria-live="polite"]')
      ?.textContent;
    expect(announcement).toContain('Removing old indexes');
    expect(announcement).not.toContain('model download');
  });

  it('does not display host failure details', () => {
    const { element } = render({
      ready: false,
      downloading: false,
      error: { message: 'private' },
    });
    expect(element.textContent).not.toContain('private');
    expect(element.querySelector('button')?.textContent).toContain('Retry');
  });
});
