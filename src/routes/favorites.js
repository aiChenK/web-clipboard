const express = require('express');
const { requireAuth } = require('../middleware/auth');
const { getUserStorage } = require('../storage');
const { readMessageFilters, toPublicMessage } = require('../message');
const { validateGroup } = require('../groups');

const router = express.Router();

router.get('/', requireAuth, validateGroup('query', true), readMessageFilters, async (req, res) => {
  const { userId } = req;
  const storage = getUserStorage(userId);
  const paged = req.query.paged === 'true';
  const page = paged
    ? await storage.page({ ...req.pagination, ...req.filters, onlyFavorites: true })
    : await storage.favorites(req.filters);
  res.json({
    ...page,
    messages: page.messages.map((msg) => toPublicMessage(msg, userId)),
    total: paged ? page.total : page.messages.length,
    allFavoritesTotal: page.counts.favorites
  });
});

async function setFavorite(req, res) {
  const { userId } = req;
  const { id } = req.params;
  const favorite = req.method === 'POST';
  const item = await getUserStorage(userId).update(id, 'favorite', favorite);
  if (!item) return res.status(404).json({ error: '消息不存在' });
  const message = toPublicMessage(item, userId);
  req.app.get('io').broadcastFavorite(userId, { id, favorite, message });
  return res.json({ success: true, message });
}

router.post('/:id/favorite', requireAuth, setFavorite);
router.delete('/:id/favorite', requireAuth, setFavorite);

module.exports = router;
