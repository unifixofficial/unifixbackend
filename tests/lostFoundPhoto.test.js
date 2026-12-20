const test = require('node:test');
const assert = require('node:assert/strict');
const prisma = require('../config/prisma');
const lostFoundController = require('../controllers/lostFoundController');
const lostReportController = require('../controllers/lostReportController');

function createRes() {
  const res = {
    statusCode: 200,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    },
  };
  return res;
}

test('lostFoundController.feed returns creator postedByPhoto without extra requests', async () => {
  const origFindMany = prisma.lostFound.findMany;
  const capturedQueries = [];

  prisma.lostFound.findMany = async (args) => {
    capturedQueries.push(args);
    return [
      {
        id: 'lf-1',
        itemName: 'Wallet',
        postedById: 'user-2',
        postedByName: 'Aarav',
        createdAt: new Date(1700000000000),
        updatedAt: new Date(1700000000000),
        handedAt: null,
        postedBy: { profilePhoto: 'https://cdn.example.com/aarav.jpg' },
      },
      {
        id: 'lf-2',
        itemName: 'Keys',
        postedById: 'user-3',
        postedByName: 'Neha',
        createdAt: new Date(1700000000000),
        updatedAt: new Date(1700000000000),
        handedAt: null,
        postedBy: { profilePhoto: null },
      },
    ];
  };

  try {
    const req = { user: { uid: 'user-1' }, query: { limit: '10' } };
    const res = createRes();
    await lostFoundController.feed(req, res);

    assert.equal(res.statusCode, 200);
    assert.deepEqual(capturedQueries[0].include, {
      postedBy: { select: { profilePhoto: true } },
    });
    assert.equal(res.body.items[0].postedByPhoto, 'https://cdn.example.com/aarav.jpg');
    assert.equal(res.body.items[0].postedBy, 'user-2');
    assert.equal(res.body.items[0].isMyPost, false);
    assert.equal(res.body.items[1].postedByPhoto, null);

    // Also verify incremental `since` branch
    const reqSince = { user: { uid: 'user-2' }, query: { since: '1699999999000' } };
    const resSince = createRes();
    await lostFoundController.feed(reqSince, resSince);

    assert.equal(resSince.statusCode, 200);
    assert.equal(resSince.body.items[0].postedByPhoto, 'https://cdn.example.com/aarav.jpg');
    assert.equal(resSince.body.items[0].postedBy, 'user-2');
    assert.equal(resSince.body.items[0].isMyPost, true);
  } finally {
    prisma.lostFound.findMany = origFindMany;
  }
});

test('lostFoundController.myPosts returns creator postedByPhoto', async () => {
  const origFindMany = prisma.lostFound.findMany;
  prisma.lostFound.findMany = async () => [
    {
      id: 'lf-1',
      itemName: 'Wallet',
      postedById: 'user-1',
      postedByName: 'Shahid',
      createdAt: new Date(1700000000000),
      updatedAt: new Date(1700000000000),
      handedAt: null,
      postedBy: { profilePhoto: 'https://cdn.example.com/shahid.jpg' },
    },
  ];

  try {
    const req = { user: { uid: 'user-1' }, query: {} };
    const res = createRes();
    await lostFoundController.myPosts(req, res);

    assert.equal(res.statusCode, 200);
    assert.equal(res.body.items[0].postedByPhoto, 'https://cdn.example.com/shahid.jpg');
    assert.equal(res.body.items[0].postedBy, 'user-1');
  } finally {
    prisma.lostFound.findMany = origFindMany;
  }
});

test('lostReportController.feed returns creator postedByPhoto for lost posts', async () => {
  const origFindMany = prisma.lostReport.findMany;
  const capturedQueries = [];

  prisma.lostReport.findMany = async (args) => {
    capturedQueries.push(args);
    if (args.select?.id) return [];
    return [
      {
        id: 'lr-1',
        itemName: 'ID Card',
        postedById: 'user-4',
        postedByName: 'Riya',
        postedAt: new Date(1700000000000),
        postedBy: { profilePhoto: 'https://cdn.example.com/riya.jpg' },
      },
      {
        id: 'lr-2',
        itemName: 'Bottle',
        postedById: 'user-5',
        postedByName: 'Karan',
        postedAt: new Date(1700000000000),
        postedBy: { profilePhoto: null },
      },
    ];
  };

  try {
    const req = { user: { uid: 'user-1' }, query: { limit: '10' } };
    const res = createRes();
    await lostReportController.feed(req, res);

    assert.equal(res.statusCode, 200);
    assert.deepEqual(capturedQueries[0].include, {
      postedBy: { select: { profilePhoto: true } },
    });
    assert.equal(res.body.items[0].postedByPhoto, 'https://cdn.example.com/riya.jpg');
    assert.equal(res.body.items[0].postedBy, undefined);
    assert.equal(res.body.items[1].postedByPhoto, null);

    // Also verify incremental `since` branch
    const reqSince = { user: { uid: 'user-4' }, query: { since: '1699999999000' } };
    const resSince = createRes();
    await lostReportController.feed(reqSince, resSince);

    assert.equal(resSince.statusCode, 200);
    assert.equal(resSince.body.items[0].postedByPhoto, 'https://cdn.example.com/riya.jpg');
    assert.equal(resSince.body.items[0].isMyPost, true);
  } finally {
    prisma.lostReport.findMany = origFindMany;
  }
});
