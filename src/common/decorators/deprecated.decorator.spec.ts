import { ApiOperation } from '@nestjs/swagger';
import { buildDeprecationInfo, Deprecated } from './deprecated.decorator';

const options = {
  sunset: '2027-06-30T23:59:59Z',
  link: 'https://docs.example.com/migrate',
};

describe('@Deprecated', () => {
  it('formats headers per RFC 9745, RFC 8594 and RFC 8288', () => {
    expect(
      buildDeprecationInfo({ ...options, since: '2023-06-30T23:59:59Z' })
        .headers,
    ).toEqual({
      Deprecation: '@1688169599',
      Sunset: 'Wed, 30 Jun 2027 23:59:59 GMT',
      Link:
        '<https://docs.example.com/migrate>; rel="deprecation"; type="text/html", ' +
        '<https://docs.example.com/migrate>; rel="sunset"; type="text/html"',
    });
  });

  it.each([
    [{ ...options, sunset: 'soon' }, 'sunset must be'],
    [{ ...options, since: '2028-01-01' }, 'must not be earlier'],
    [{ ...options, link: 'http://docs.example.com' }, 'HTTPS'],
  ])('rejects %j when the class is defined', (invalid, message) => {
    expect(() => Deprecated(invalid)).toThrow(message);
  });

  it('keeps the operation summary in either decorator order', () => {
    class Controller {
      @Deprecated(options)
      @ApiOperation({ summary: 'Above' })
      above() {}

      @ApiOperation({ summary: 'Below' })
      @Deprecated(options)
      below() {}
    }
    const metadata = (name: 'above' | 'below') =>
      Reflect.getMetadata(
        'swagger/apiOperation',
        Controller.prototype[name],
      ) as object;
    expect(metadata('above')).toMatchObject({
      summary: 'Above',
      deprecated: true,
    });
    expect(metadata('below')).toMatchObject({
      summary: 'Below',
      deprecated: true,
    });
  });
});
