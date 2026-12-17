'use strict';

// These are the animated custom emojis uploaded to the Discord application.
// Keep them as inline emoji tokens; the image files are never attached to cards.
const EMOJI_TOKENS = Object.freeze({
  loading: '<a:43798:1582649813466488906>',
  success: '<a:43799:1582649832353304586>',
});

function getEmojiTokens() {
  return EMOJI_TOKENS;
}

module.exports = { EMOJI_TOKENS, getEmojiTokens };
