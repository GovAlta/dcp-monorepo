import axios, { isAxiosError } from 'axios';
import { Logger } from 'winston';
import { getFormsSchema, newListing } from './router';

jest.mock('axios');

const axiosMock = jest.mocked(axios);
const isAxiosErrorMock = jest.mocked(isAxiosError);

describe('listings router', () => {
  const formApiUrl = new URL('https://form.example/form/v1');
  const eventServiceUrl = new URL('https://event.example/event/v1');
  let logger: Logger;
  let res: { status: jest.Mock; json: jest.Mock; send: jest.Mock };

  const request = (params = {}, body = {}) =>
    ({ params, body, user: { token: { bearer: 'token' } } }) as never;

  beforeEach(() => {
    jest.resetAllMocks();
    isAxiosErrorMock.mockImplementation(
      (e) => !!(e as { isAxiosError?: boolean })?.isAxiosError,
    );
    logger = { error: jest.fn(), warn: jest.fn() } as unknown as Logger;
    res = {
      status: jest.fn().mockReturnThis(),
      json: jest.fn().mockReturnThis(),
      send: jest.fn().mockReturnThis(),
    };
  });

  describe('getFormsSchema', () => {
    it('rejects definition ids that are not allowed without calling the form service', async () => {
      await getFormsSchema(logger, formApiUrl)(
        request({ definitionId: '../../forms' }),
        res as never,
        jest.fn(),
      );

      expect(axiosMock.get).not.toHaveBeenCalled();
      expect(res.status).toHaveBeenCalledWith(404);
    });

    it('fetches the intake form definition', async () => {
      axiosMock.get.mockResolvedValue({
        data: { dataSchema: { type: 'object' }, uiSchema: { type: 'Control' } },
      });

      await getFormsSchema(logger, formApiUrl)(
        request({ definitionId: 'common-capabilities-intake' }),
        res as never,
        jest.fn(),
      );

      expect(axiosMock.get).toHaveBeenCalledWith(
        `${formApiUrl}/definitions/common-capabilities-intake`,
        { headers: { Authorization: 'Bearer token' } },
      );
      expect(res.status).toHaveBeenCalledWith(200);
    });

    it('returns the upstream status without echoing the upstream body', async () => {
      axiosMock.get.mockRejectedValue({
        isAxiosError: true,
        response: { status: 502, data: '<script>alert(1)</script>' },
      });

      await getFormsSchema(logger, formApiUrl)(
        request({ definitionId: 'common-capabilities-intake' }),
        res as never,
        jest.fn(),
      );

      expect(res.status).toHaveBeenCalledWith(502);
      expect(res.json).toHaveBeenCalledWith({
        error: 'failed to get forms schema',
      });
      expect(res.send).not.toHaveBeenCalled();
    });

    it('handles request errors that have no response', async () => {
      axiosMock.get.mockRejectedValue({ isAxiosError: true });

      await getFormsSchema(logger, formApiUrl)(
        request({ definitionId: 'common-capabilities-intake' }),
        res as never,
        jest.fn(),
      );

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith({
        error: 'failed to get forms schema',
      });
    });
  });

  describe('newListing', () => {
    it('responds once when the submission notification fails', async () => {
      axiosMock.post
        .mockResolvedValueOnce({ data: { id: 'form-1', status: 'submitted' } })
        .mockRejectedValueOnce({
          isAxiosError: true,
          response: { status: 500, data: 'event service error' },
        });

      await newListing(logger, formApiUrl, eventServiceUrl)(
        request({}, { formData: { serviceName: 'Service' } }),
        res as never,
        jest.fn(),
      );

      expect(res.status).toHaveBeenCalledTimes(1);
      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.json).toHaveBeenCalledWith({
        error: 'failed to notify reviewers',
      });
      expect(res.send).not.toHaveBeenCalled();
    });
  });
});
