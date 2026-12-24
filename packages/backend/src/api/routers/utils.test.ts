import { expect, mockObject } from 'earl'
import { Context } from 'koa'

import {
  ControllerBadRequestResult,
  ControllerCreatedResult,
  ControllerNotFoundResult,
  ControllerRedirectResult,
  ControllerSuccessResult,
} from '../controllers/ControllerResult'
import { applyControllerResult, getPagination } from './utils'

const SUCCESS_RESULT: ControllerSuccessResult = {
  type: 'success',
  content: 'content',
}

const CREATED_RESULT: ControllerCreatedResult = {
  type: 'created',
  content: { id: 1 },
}

const BAD_REQUEST_RESULT: ControllerBadRequestResult = {
  type: 'bad request',
  message: 'content',
}

const NOT_FOUND_RESULT: ControllerNotFoundResult = {
  type: 'not found',
  message: 'content',
}

const REDIRECT_RESULT: ControllerRedirectResult = {
  type: 'redirect',
  url: 'url',
}

describe(applyControllerResult.name, () => {
  const ctx = mockObject<Context>({
    redirect: (url) => url,
  })

  it('handles success result', () => {
    applyControllerResult(ctx, SUCCESS_RESULT)
    expect(ctx.status).toEqual(200)
    expect(ctx.body).toEqual(SUCCESS_RESULT.content)
  })

  it('handles created result', () => {
    applyControllerResult(ctx, CREATED_RESULT)
    expect(ctx.status).toEqual(201)
    expect(ctx.body).toEqual(CREATED_RESULT.content)
  })

  it('handles bad request result', () => {
    applyControllerResult(ctx, BAD_REQUEST_RESULT)
    expect(ctx.status).toEqual(400)
    expect(ctx.customMessage).toEqual(BAD_REQUEST_RESULT.message)
  })

  it('handles not found result', () => {
    applyControllerResult(ctx, NOT_FOUND_RESULT)
    expect(ctx.status).toEqual(404)
    expect(ctx.customMessage).toEqual(NOT_FOUND_RESULT.message)
  })

  it('handles redirect result', () => {
    applyControllerResult(ctx, REDIRECT_RESULT)
    expect(ctx.redirect).toHaveBeenOnlyCalledWith(REDIRECT_RESULT.url)
  })
})

describe(getPagination.name, () => {
  it('uses the first page of 50 rows by default', () => {
    expect(getPagination({})).toEqual({ limit: 50, offset: 0 })
  })

  it('turns a page into an offset', () => {
    expect(getPagination({ page: 3, perPage: 20 })).toEqual({
      limit: 20,
      offset: 40,
    })
  })

  it('keeps rows per page between 1 and 200', () => {
    expect(getPagination({ perPage: 0 }).limit).toEqual(1)
    expect(getPagination({ perPage: 1000 }).limit).toEqual(200)
  })

  it('keeps the offset an exact integer for any page', () => {
    for (const perPage of [1, 50, 200]) {
      for (const page of [Number.MAX_SAFE_INTEGER, 2 ** 60, 1e308]) {
        const { offset } = getPagination({ page, perPage })
        expect(Number.isSafeInteger(offset)).toEqual(true)
        expect(offset % perPage).toEqual(0)
      }
    }
  })

  it('leaves a large page that still has an exact offset as it is', () => {
    expect(getPagination({ page: 2 ** 40, perPage: 200 }).offset).toEqual(
      (2 ** 40 - 1) * 200
    )
  })
})
