import { success } from 'zod';
import prisma from '../config/database.js'
import { hashApiKey } from '../utils/crypto.js'

function createAuthMiddleware(headerName, keyField) {
    return async function (req, res, next) {
        try {
            const apiKey = req.get(headerName);

            if(!apiKey) {
                return res.status(401).json({
                    success: false,
                    message: 'Authentication key is required'
                })
            }

            const workspace = await prisma.workspace.findUnique({
                where: {
                    [keyField]: hashApiKey(apiKey)
                },
                select: {
                    id: true,
                    name: true
                }
            })

            if (!workspace) {
                return res.status(401).json({
                    success: false,
                    message: 'Invalid authentication key'
                })
            }

            req.workspaceId = workspace.id;
            req.workspace = workspace;

            next();
        } catch (error) {
            next(error)
        }
    }
}

export const authenticateCustomer = createAuthMiddleware(
    'X-API-Key',
    'apiKeyHash'
)

export const authenticateProvider = createAuthMiddleware(
    'X-Provider-Key',
    'providerKeyHash'
)