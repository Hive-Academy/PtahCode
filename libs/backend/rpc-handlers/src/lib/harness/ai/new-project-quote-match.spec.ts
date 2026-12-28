import { foldForMatch, quoteMatchesValue } from './new-project-quote-match';

describe('quoteMatchesValue', () => {
  describe('rejects a value the quote does not state', () => {
    it.each([
      ['5 users', 'we have 15 users'],
      ['50', 'I have 500 users'],
      ['ai', 'I want to email customers'],
      ['Free', 'a marketplace for freelancers'],
      ['plan', 'a planet for people'],
      ['port', 'customer support tools'],
      ['No payments', 'payments through Stripe'],
      ['Not free', 'a free tier for everyone'],
      // A short noun cannot be swapped when the value is one or two words.
      ['Dog sitter', 'a sitter for pets'],
      ['Gym members', 'members only'],
      ['Tax software', 'software for teams'],
      ['Monthly fee', 'Members pay monthly'],
      // A stem fold must not join different words.
      ['bake', 'a bakery'],
      ['gyms', 'a gymnasium app'],
    ])('value %j against quote %j', (value, quote) => {
      expect(quoteMatchesValue(value, quote)).toBe(false);
    });
  });

  describe('accepts an honest value', () => {
    it.each([
      ['Sell art online with ads', 'sell art online with ads'],
      ['Online', 'sell art online with ads'],
      ['Art with ads', 'sell art online with ads'],
      ['Monthly fee', 'a monthly fee for members'],
      ['Teachers', 'a tool for teacher'],
      ['Monthly', 'pay per month'],
      ['Payments', 'payment through Stripe'],
      ['10k users', 'about 10,000 users'],
      ['1000', 'a budget of 1,000'],
      ['5 users', 'five users at first'],
      ['10000 people', 'ten thousand people'],
      ['Cafe owners', 'owners of a café'],
      ['No payments', 'no payments at all'],
      ['5 users', 'we have 5 users'],
      ['Tool for teachers', 'a tool to help teachers'],
      ['shop', 'shopping for gifts'],
      ['gyms', 'for gym owners'],
      ['pets', 'a pet app'],
      ['kids', 'for kid'],
      ['apps', 'an app'],
      ['CRM for gyms', 'a crm for gym owners'],
      ['plan', 'planning a trip'],
      ['Bakeries', 'a bakery'],
      ['bakery', 'we run bakeries'],
    ])('value %j against quote %j', (value, quote) => {
      expect(quoteMatchesValue(value, quote)).toBe(true);
    });

    it('accepts a value written without spaces when its characters come from the quote', () => {
      expect(quoteMatchesValue('宠物店', '我想做一个宠物店的预约系统')).toBe(
        true,
      );
      expect(
        quoteMatchesValue('宠物店预约', '我想做一个宠物店的预约系统'),
      ).toBe(true);
    });
  });

  describe('a negation in the quote must be in the value', () => {
    it.each([
      ['payments', 'no payments'],
      ['free', 'not free'],
      ['free plan', 'not a free plan'],
      ['ads', 'a tool without ads'],
      ['ads', 'we will never show ads'],
      ['Abo', 'kein Abo'],
      ['pagos', 'sin pagos'],
      ['платно', 'не платно'],
      ['预约', '不需要预约系统'],
      ['予約', '予約はいりません'],
    ])('rejects value %j against quote %j', (value, quote) => {
      expect(quoteMatchesValue(value, quote)).toBe(false);
    });

    it.each([
      ['no payments', 'no payments at all'],
      ['not free', 'it is not free'],
      ['without ads', 'a tool without ads'],
      ['kein Abo', 'wir wollen kein Abo'],
      ['sin pagos', 'una app sin pagos'],
      ['не платно', 'это не платно'],
      ['不需要预约', '我们不需要预约系统'],
    ])(
      'accepts the honest negated value %j against quote %j',
      (value, quote) => {
        expect(quoteMatchesValue(value, quote)).toBe(true);
      },
    );

    it.each([
      ['ads', "an app that doesn't show ads"],
      ['free plan', "we don't have a free plan"],
      ['payments', 'users cannot make payments'],
      ['payments', "we won't take payments"],
      ['payments', 'payments aren\u2019t needed'],
      ['payments', 'neither payments nor ads'],
      ['ads', 'ads doesnt apply here'],
      ['ads', 'nobody wants ads'],
    ])(
      'rejects value %j against a quote with a contraction or another negator %j',
      (value, quote) => {
        expect(quoteMatchesValue(value, quote)).toBe(false);
      },
    );

    it.each([
      ['500 members', 'we do not have a budget yet, 500 members expected'],
      ['Dogs and cats', 'Dogs and cats, no fish'],
      ['500', 'about 500, nothing more'],
      ['500 users', '500 users, no more'],
      ['teachers', 'a no-code tool for teachers'],
      ['kids', 'a non-profit app for kids'],
      ['500 Nutzer', 'Start im Mai für 500 Nutzer'],
      ['宠物店', '我想做一个宠物店的预约系统，不过先做网页版'],
      ['teachers', "we don't charge. It is for teachers"],
    ])(
      'accepts value %j, a negation in another clause of the quote %j',
      (value, quote) => {
        expect(quoteMatchesValue(value, quote)).toBe(true);
      },
    );

    it.each([
      ['no payments', 'no login needed. Payments are taken'],
      ['not free', 'free for kids, not for adults'],
      ['no ads', 'no login, ads on every page'],
    ])(
      'rejects a negated value %j that only an unrelated negation of %j supports',
      (value, quote) => {
        expect(quoteMatchesValue(value, quote)).toBe(false);
      },
    );

    it.each([
      'I do not want any of the users to make payments',
      "we're not going to charge for payments",
      "we won't be adding any kind of payments",
      'there will not be any need for payments at launch',
      "we'd rather not spend time on the whole payments thing",
      "we don't want to include any payments",
      'we do not plan to offer any kind of payments',
      'no plans to ever add payments',
      'payments is something that we are certainly not going to build',
      'we do not think that we really need payments in the first version',
    ])(
      'rejects value "payments" against the long-range negation %j',
      (quote) => {
        expect(quoteMatchesValue('payments', quote)).toBe(false);
      },
    );

    it.each([
      ['payments', 'payments, without ads'],
      ['payments', 'we do not want any ads at all, only payments for sellers'],
      [
        'payments',
        'I really do not like the old design of the page. Payments are needed',
      ],
      ['500 members', 'we have no plans to hire yet; 500 members are expected'],
    ])(
      'accepts value %j when the negation is across a clause break in %j',
      (value, quote) => {
        expect(quoteMatchesValue(value, quote)).toBe(true);
      },
    );

    it('measures a clause in characters, not UTF-16 units, around an emoji', () => {
      expect(
        quoteMatchesValue('宠物店', '😀😀😀😀😀😀宠物店，不需要登录'),
      ).toBe(true);
    });

    it('handles a long run of an unspaced negation', () => {
      expect(quoteMatchesValue('预约', '不'.repeat(4000))).toBe(false);
      expect(quoteMatchesValue('预约', `${'不，'.repeat(2000)}预约`)).toBe(
        true,
      );
    });

    it('accepts a negated value that the quote negates in its own clause', () => {
      expect(
        quoteMatchesValue('no payments', "we are fine, there's no payments"),
      ).toBe(true);
      expect(quoteMatchesValue('no ads', "ads don't belong here")).toBe(false);
    });

    it('still rejects a negated value that the quote states without negation', () => {
      expect(quoteMatchesValue('не платно', 'платно')).toBe(false);
      expect(quoteMatchesValue('without ads', 'a tool with ads')).toBe(false);
    });
  });

  describe('two-letter acronyms in capitals', () => {
    it.each([
      ['VR game', 'a game for kids'],
      ['AI tutor', 'a human tutor'],
      ['HR software', 'payroll software for shops'],
    ])('rejects value %j against quote %j', (value, quote) => {
      expect(quoteMatchesValue(value, quote)).toBe(false);
    });

    it.each([
      ['VR game', 'a VR game for kids'],
      ['AI tutor', 'an ai tutor for kids'],
    ])('accepts value %j against quote %j', (value, quote) => {
      expect(quoteMatchesValue(value, quote)).toBe(true);
    });
  });

  describe('number magnitudes', () => {
    it.each([
      ['5 users', '5 million users'],
      ['5 users', '5 billion users'],
      ['5 users', '5 hundred users'],
      ['3 users', '3 thousand users'],
    ])('rejects value %j against quote %j', (value, quote) => {
      expect(quoteMatchesValue(value, quote)).toBe(false);
    });

    it.each([
      ['300 users', 'three hundred users'],
      ['21 users', 'twenty one users'],
      ['5b users', '5 billion users'],
      ['2m users', 'two million users'],
      ['300000 users', 'three hundred thousand users'],
      ['500', 'about five hundred'],
    ])('accepts value %j against quote %j', (value, quote) => {
      expect(quoteMatchesValue(value, quote)).toBe(true);
    });
  });

  describe('a number is one word', () => {
    it.each([
      ['10 users', 'we have 10.5 users'],
      ['10 users', 'version 1.10 users'],
      ['5', '1,5'],
      ['5', 'it is -5 degrees'],
      ['10', 'we have 10.5'],
      ['5 users', '1,5 users'],
    ])('rejects value %j against quote %j', (value, quote) => {
      expect(quoteMatchesValue(value, quote)).toBe(false);
    });

    it.each([
      ['10 users', 'we have 10 users.'],
      ['10.5 users', 'we have 10.5 users'],
      ['5', 'about 5, maybe 6'],
      ['15', 'between 10-15 users'],
    ])('accepts value %j against quote %j', (value, quote) => {
      expect(quoteMatchesValue(value, quote)).toBe(true);
    });
  });

  it('rejects an unspaced-script value with a character the quote lacks', () => {
    expect(quoteMatchesValue('宠物店贷款', '我想做一个宠物店的预约系统')).toBe(
      false,
    );
  });

  it('rejects empty input', () => {
    expect(quoteMatchesValue('', 'some quote here')).toBe(false);
    expect(quoteMatchesValue('value', '   ')).toBe(false);
  });
});

describe('foldForMatch', () => {
  it('writes number forms one way', () => {
    expect(foldForMatch('10K and 1,000,000 and five')).toBe(
      '10000 and 1000000 and 5',
    );
    expect(foldForMatch('Ten thousand')).toBe('10000');
  });

  it('keeps hundred and billion as magnitudes', () => {
    expect(foldForMatch('three hundred users')).toBe('300 users');
    expect(foldForMatch('5 billion and 2b and 1.5 million')).toBe(
      '5000000000 and 2000000000 and 1500000',
    );
    expect(foldForMatch('twenty-one and one two')).toBe('21 and 1 2');
    expect(foldForMatch('3 hundred thousand')).toBe('300000');
  });

  it('does not treat a word that merely starts like a number word as one', () => {
    expect(foldForMatch('constructor onerous')).toBe('constructor onerous');
  });
});
