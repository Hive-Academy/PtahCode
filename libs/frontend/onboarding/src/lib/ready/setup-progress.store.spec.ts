import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { OnboardingFlagService } from '../first-run/onboarding-flag.service';
import { SetupProgressStore } from './setup-progress.store';
import { STEP_URL } from './ready-steps';

describe('SetupProgressStore', () => {
  const navigateByUrl = jest.fn<Promise<boolean>, [string]>();
  const markStep = jest.fn();
  const router = { url: STEP_URL.connect, navigateByUrl };
  const credit = { step: 'connect', outcome: 'skipped' } as const;
  let store: SetupProgressStore;
  beforeEach(() => {
    router.url = STEP_URL.connect;
    navigateByUrl.mockReset();
    markStep.mockClear();
    TestBed.configureTestingModule({
      providers: [
        { provide: Router, useValue: router },
        { provide: OnboardingFlagService, useValue: { markStep } },
      ],
    });
    store = TestBed.inject(SetupProgressStore);
  });
  it.each(['reject', 'cancel'])(
    'offers retry and gives no credit after %s',
    async (failure) => {
      if (failure === 'reject')
        navigateByUrl.mockRejectedValueOnce(new Error('failed'));
      else navigateByUrl.mockResolvedValueOnce(false);
      await store.goToStep('cli', credit);
      expect(markStep).not.toHaveBeenCalled();
      expect(store.failure()?.target).toBe('cli');
      navigateByUrl.mockImplementationOnce(async (url) => {
        router.url = url;
        return true;
      });
      store.retry();
      await Promise.resolve();
      expect(markStep).toHaveBeenCalledWith('connect', 'skipped');
      expect(store.failure()).toBeNull();
    },
  );
  it('never credits a redirect to another page', async () => {
    navigateByUrl.mockImplementationOnce(async () => {
      router.url = '/chat';
      return true;
    });
    expect(await store.goToStep('home', credit)).toBe(false);
    expect(markStep).not.toHaveBeenCalled();
  });
  it('never opens an unavailable step', async () => {
    expect(await store.goToStep('project')).toBe(false);
    expect(navigateByUrl).not.toHaveBeenCalled();
  });
});
