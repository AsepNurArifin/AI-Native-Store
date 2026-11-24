import { commerceMutation } from '../../../../../utils/commerce-http'

export default defineEventHandler(event => commerceMutation(event, false, 'payment-proof'))
