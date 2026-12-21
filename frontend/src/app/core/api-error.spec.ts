import assert from 'node:assert/strict';
import { test } from '../../../../shared/testing/harness';
import { apiErrorMessage, REQUEST_TOO_LARGE } from './api-error';

test('API errors: the message the API sent is shown as it is', () => {
  const message =
    'This report is too large to download (over 100 MB). Split the Sales Report into shorter date ranges and calculate each one.';
  assert.equal(apiErrorMessage(413, { statusCode: 413, message }, 'fallback'), message);
  assert.equal(
    apiErrorMessage(400, { message: 'The request is not valid.' }, 'fallback'),
    'The request is not valid.',
  );
  assert.equal(
    apiErrorMessage(400, { message: ['First.', 'Second.'] }, 'fallback'),
    'First.; Second.',
  );
});

test('API errors: a 413 without a message, such as the proxy page, says what to do', () => {
  assert.equal(
    apiErrorMessage(413, '<html><body>413 Request Entity Too Large</body></html>', 'x'),
    REQUEST_TOO_LARGE,
  );
  assert.equal(apiErrorMessage(413, null, 'x'), REQUEST_TOO_LARGE);
  assert.equal(
    REQUEST_TOO_LARGE,
    'This is more than the server accepts in one request. Split it into smaller parts, such as a Sales Report for a shorter date range, and try again.',
  );
});

test('API errors: other errors without a message keep the fallback', () => {
  assert.equal(
    apiErrorMessage(500, '<html>Bad Gateway</html>', 'Http failure 500'),
    'Http failure 500',
  );
  assert.equal(apiErrorMessage(404, { message: '' }, 'Not found'), 'Not found');
});
