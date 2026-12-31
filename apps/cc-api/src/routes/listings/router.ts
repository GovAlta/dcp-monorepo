import { TokenProvider } from '@abgov/adsp-service-sdk';
import { RequestHandler, Response, Router } from 'express';
import { Logger } from 'winston';
import axios, { isAxiosError } from 'axios';
import { exportServicesRoadmap, getService, getServices } from './services';
import { DataCache } from '../../cache/types';
import { SiteVerifyResponse } from './types';
import { v4 as uuidv4, validate as uuidValidate } from 'uuid';
import { environment } from '../../environments/environment';
import authorize, {
  VALUE_SERVICE,
  DEFAULT_ADMIN,
  FORM_SERVICE,
  EVENT_SERVICE,
} from '../../middleware/authorize';

const INTAKE_FORM_DEFINITION_ID = 'common-capabilities-intake';
// Only these form definitions can be fetched through this API, so request input
// never ends up in the form service URL.
const FORM_DEFINITION_IDS = [INTAKE_FORM_DEFINITION_ID];

// Responds with a fixed message rather than the exception or upstream body, so
// error details are never reflected back to the client.
function sendError(
  res: Response,
  logger: Logger,
  e: unknown,
  message: string,
): void {
  if (isAxiosError(e) && e.response) {
    logger.error(e.response.data, message);
    res.status(e.response.status).json({ error: message });
  } else {
    logger.error(message, { error: e });
    res.status(400).json({ error: message });
  }
}

interface RouterOptions {
  logger: Logger;
  offlineAccessTokenProvider: TokenProvider;
  formApiUrl: URL;
  eventServiceUrl: URL;
  valueServiceUrl: URL;
  cache: DataCache;
}

export function verifyCaptcha(
  logger: Logger,
  RECAPTCHA_SECRET: string,
  SCORE_THRESHOLD = 0.5,
): RequestHandler {
  return async (req, _res, next) => {
    if (!RECAPTCHA_SECRET) {
      next();
    } else {
      try {
        const { captchaToken } = req.body;
        const { data } = await axios.post<SiteVerifyResponse>(
          `https://www.google.com/recaptcha/api/siteverify?secret=${RECAPTCHA_SECRET}&response=${captchaToken}`,
        );
        console.log(data);

        if (
          !data.success ||
          !['submit'].includes(data.action) ||
          data.score < SCORE_THRESHOLD
        ) {
          logger.warn(
            `Captcha verification failed for form gateway with result '${data.success}' on action '${data.action}' with score ${data.score}.`,
            { context: 'DigitalMarketplace' },
          );

          return _res
            .status(401)
            .send(
              'Request rejected because captcha verification not successful.',
            );
        }

        next();
      } catch (err) {
        next(err);
      }
    }
  };
}

export function getFormsSchema(
  logger: Logger,
  formApiUrl: URL,
): RequestHandler {
  return async (req, res) => {
    const definitionId = FORM_DEFINITION_IDS.find(
      (id) => id === req.params.definitionId,
    );
    if (!definitionId) {
      res.status(404).json({ error: 'form definition not found' });
      return;
    }

    try {
      const token = req.user.token.bearer;

      const getFormsSchemaData = await axios.get(
        `${formApiUrl}/definitions/${definitionId}`,
        {
          headers: {
            Authorization: `Bearer ${token}`,
          },
        },
      );

      res.status(200).send({
        dataSchema: getFormsSchemaData.data.dataSchema,
        uiSchema: getFormsSchemaData.data.uiSchema,
      });
    } catch (e) {
      sendError(res, logger, e, 'failed to get forms schema');
    }
  };
}

export function newListing(
  logger: Logger,
  formApiUrl: URL,
  eventServiceUrl: URL,
): RequestHandler {
  return async (req, res) => {
    try {
      const token = req.user.token.bearer;
      const requestBody = req.body;

      // Submit the listing for review
      const listingApiCall = await axios.post(
        `${formApiUrl}/forms`,
        {
          definitionId: INTAKE_FORM_DEFINITION_ID,
          data: {
            ...requestBody.formData,
            appId:
              !requestBody.formData.appId ||
              !uuidValidate(requestBody.formData.appId)
                ? uuidv4()
                : requestBody.formData.appId,
          },
          submit: true,
        },
        {
          headers: {
            Authorization: `Bearer ${token}`,
          },
        },
      );

      if (listingApiCall.data.status === 'submitted') {
        try {
          // Notify the user about their submission
          await axios.post(
            `${eventServiceUrl}/events`,
            {
              namespace: 'common-capabilities',
              name: requestBody.formData.appId
                ? 'listing-submitted-edit'
                : 'listing-submitted-new',
              timestamp: new Date().toISOString(),
              payload: {
                userEmail: requestBody.formData.editorEmail,
                appName: requestBody.formData.serviceName,
                userName: requestBody.formData.editorName,
              },
            },
            {
              headers: {
                Authorization: `Bearer ${token}`,
              },
            },
          );
          const reviewerEmails = environment.REVIEWER_EMAILS.split(',');

          // Notify the reviewers
          await Promise.all(
            reviewerEmails.map((reviewerEmail) =>
              axios.post(
                `${eventServiceUrl}/events`,
                {
                  namespace: 'common-capabilities',
                  name: requestBody.formData.appId
                    ? 'listing-submitted-edit-reviewer'
                    : 'listing-submitted-new-reviewer',
                  timestamp: new Date().toISOString(),
                  payload: {
                    userEmail: reviewerEmail,
                    appName: requestBody.formData.serviceName,
                    userName: requestBody.formData.editorName,
                    editorEmail: requestBody.formData.editorEmail,
                    formId: listingApiCall?.data?.submission?.id || '',
                  },
                },
                {
                  headers: {
                    Authorization: `Bearer ${token}`,
                  },
                },
              ),
            ),
          );
        } catch (e) {
          sendError(res, logger, e, 'failed to notify reviewers');
          return;
        }
      }
      res.status(201).send({
        result: {
          id: listingApiCall.data.id,
          status: listingApiCall.data.status,
        },
      });
    } catch (e) {
      sendError(res, logger, e, 'failed to submit listing');
    }
  };
}

function clearCache(cache: DataCache): RequestHandler {
  return async (req, res) => {
    console.log(req.user);
    await cache.clear();
    res.status(200).send();
  };
}

export function createListingsRouter({
  logger,
  formApiUrl,
  valueServiceUrl,
  eventServiceUrl,
  cache,
}: RouterOptions): Router {
  const router = Router();

  router.get(
    '/listings/schema/:definitionId',
    authorize([FORM_SERVICE.WRITE]),
    getFormsSchema(logger, formApiUrl),
  );

  router.post(
    '/listings',
    authorize([FORM_SERVICE.WRITE, EVENT_SERVICE.WRITE]),
    verifyCaptcha(logger, environment.RECAPTCHA_SECRET, 0.7),
    newListing(logger, formApiUrl, eventServiceUrl),
  );

  router.get(
    '/listings/services',
    authorize([VALUE_SERVICE.READ]),
    getServices(logger, valueServiceUrl, cache),
  );

  router.get(
    '/listings/services/:serviceId',
    authorize([VALUE_SERVICE.READ]),
    getService(logger, valueServiceUrl, cache),
  );

  router.get(
    '/listings/services/roadmap/export',
    authorize([VALUE_SERVICE.READ]),
    exportServicesRoadmap(logger, valueServiceUrl, cache),
  );

  router.post('/cache/clear', authorize([DEFAULT_ADMIN]), clearCache(cache));

  return router;
}
