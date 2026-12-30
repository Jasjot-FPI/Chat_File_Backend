import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import {
  loginAccountLimiter, loginAddressLimiter, otpRequestLimiter, otpVerifyLimiter, refreshLimiter, resetPasswordLimiter,
} from '../../middleware/rate-limit.js';
import * as controller from './auth.controller.js';

export const authRouter = Router();

authRouter.post('/login', loginAddressLimiter, loginAccountLimiter, controller.validateLogin, controller.login);
authRouter.post('/refresh', refreshLimiter, controller.refresh);
authRouter.post('/logout', controller.logout);
authRouter.post('/forgot-password', otpRequestLimiter, controller.validateForgotPassword, controller.forgotPassword);
authRouter.post('/verify-otp', otpVerifyLimiter, controller.validateVerifyOtp, controller.verifyOtp);
authRouter.post('/reset-password', resetPasswordLimiter, controller.validateResetPassword, controller.resetPassword);
authRouter.get('/me', authenticate, controller.me);
