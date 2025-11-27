import express from 'express';
import { getCurrentUser, updateTheme } from '../controllers/userController.js';
import { verifyToken } from '../middleware/authMiddleware.js';

const router = express.Router();

router.get('/me', verifyToken, getCurrentUser);
router.patch('/theme', verifyToken, updateTheme);

export default router;

